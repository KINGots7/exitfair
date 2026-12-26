import { expect, type Page } from "@playwright/test";

export const FAY = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d"; // public address, listed + already joined in Round 3
export const RPC = "https://bsc-testnet-rpc.publicnode.com";
/** All public RPCs the app may use, in fallback order (lib/config.ts PUBLIC_RPC_URLS). */
export const RPCS = ["https://bsc-testnet-rpc.publicnode.com", "https://bsc-testnet-dataseed.bnbchain.org", "https://bsc-testnet.drpc.org"] as const;

/**
 * Fixed clock for the offline Join tests (MockChain, e2e/mocks.ts joinTestChain): the page's Date is pinned here and
 * the mocked round closes JOIN_TEST_DEADLINE (one day later), so the Join screens never depend on the live round.
 * setFixedTime only fakes Date.now() / new Date(); real timers keep running. Call before page.goto.
 */
export const JOIN_TEST_NOW = new Date("2026-12-26T03:30:00Z");
export const JOIN_TEST_DEADLINE = BigInt(Math.floor(JOIN_TEST_NOW.getTime() / 1000) + 86_400);
export async function pinJoinClock(page: Page) {
  await page.clock.setFixedTime(JOIN_TEST_NOW);
}

/**
 * Read-only fake EIP-1193 wallet (no keys). Refuses anything that would sign or send.
 * chainId: hex string the wallet reports. switchTo: chain it moves to on wallet_switchEthereumChain.
 */
export async function fakeWallet(page: Page, opts: { address: string; chainId?: string; switchable?: boolean }) {
  await page.addInitScript(
    ({ address, chainId, switchable }) => {
      const listeners: Record<string, ((a: unknown) => void)[]> = {};
      let chain = chainId;
      let connected = false;
      const emit = (ev: string, a: unknown) => (listeners[ev] ?? []).forEach((f) => f(a));
      const err = (code: number, message: string) => Object.assign(new Error(message), { code });
      (window as unknown as { ethereum: unknown }).ethereum = {
        isMetaMask: true,
        async request({ method, params }: { method: string; params?: unknown[] }) {
          switch (method) {
            case "eth_requestAccounts":
              connected = true;
              return [address];
            case "eth_accounts":
              return connected ? [address] : [];
            case "eth_chainId":
              return chain;
            case "wallet_switchEthereumChain": {
              if (!switchable) throw err(4001, "User rejected the request.");
              chain = (params?.[0] as { chainId: string }).chainId;
              setTimeout(() => emit("chainChanged", chain), 0);
              return null;
            }
            default:
              throw err(4001, `Test wallet refuses ${method}`);
          }
        },
        on(ev: string, f: (a: unknown) => void) {
          (listeners[ev] ??= []).push(f);
        },
        removeListener(ev: string, f: (a: unknown) => void) {
          listeners[ev] = (listeners[ev] ?? []).filter((x) => x !== f);
        },
      };
    },
    { address: opts.address, chainId: opts.chainId ?? "0x61", switchable: opts.switchable ?? false },
  );
}

export function randomAddress() {
  const hex = [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `0x${hex}`;
}

/**
 * Collects console errors + page errors for the "0 console errors" checks.
 * allowHttpErrors: ignore ONLY Chrome's own network log line for responses a test deliberately fails
 * ("Failed to load resource: the server responded with a status of 429/500/503") - not app errors.
 */
export function watchConsole(page: Page, opts: { allowHttpErrors?: boolean } = {}) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (opts.allowHttpErrors && /^Failed to load resource: the server responded with a status of (429|500|503)\b/.test(m.text())) return;
    errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

/** No horizontal scroll; every visible interactive element is at least 44px tall. */
export async function checkLayout(page: Page) {
  const r = await page.evaluate(() => {
    const d = document.documentElement;
    const small: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [role=button]")) {
      const s = getComputedStyle(el);
      const b = el.getBoundingClientRect();
      if (s.display === "none" || s.visibility === "hidden" || b.width === 0 || b.height === 0) continue;
      if (b.height < 44) small.push(`${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute("data-testid") || "").trim().slice(0, 40)}" ${Math.round(b.height)}px`);
    }
    return { scrollWidth: d.scrollWidth, clientWidth: d.clientWidth, small };
  });
  expect(r.scrollWidth, "horizontal scroll").toBeLessThanOrEqual(r.clientWidth);
  expect(r.small, "touch targets under 44px").toEqual([]);
}

export async function waitForRound(page: Page) {
  await expect(page.getByTestId("round-id")).toHaveText(/\d+/, { timeout: 45_000 });
}

export async function connect(page: Page) {
  await page.getByTestId("connect-button").click();
  await expect(page.getByTestId("wallet-address")).toBeVisible();
}
