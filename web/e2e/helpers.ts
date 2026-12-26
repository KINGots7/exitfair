import { expect, type Page } from "@playwright/test";

export const FAY = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d"; // public address, listed + already joined in Round 3
export const RPC = "https://bsc-testnet-rpc.publicnode.com";
/** All public RPCs the app may use, in fallback order (lib/config.ts PUBLIC_RPC_URLS). */
export const RPCS = ["https://bsc-testnet-rpc.publicnode.com", "https://bsc-testnet-dataseed.bnbchain.org", "https://bsc-testnet.drpc.org"] as const;

/**
 * Live Round 4 joining deadline is 1798258038 (2026-12-26 04:07:18 UTC); the round may still be Open on chain after it.
 * Live-chain tests written for the pre-deadline screens pin the page clock before it. setFixedTime only fakes
 * Date.now() / new Date(); real timers (setTimeout/setInterval, used by the RPC fallback and the FHE SDK) keep running.
 * Must be called before page.goto.
 */
export const BEFORE_ROUND4_DEADLINE = new Date("2026-12-26T03:30:00Z");
export async function pinClockBeforeDeadline(page: Page) {
  await page.clock.setFixedTime(BEFORE_ROUND4_DEADLINE);
}

/**
 * Live Round 4 is now Settled on chain (state 4), so the live-chain Join tests written for an OPEN round would see
 * "round closed" instead of the listed / not-listed screens. This forwards every public RPC request unchanged and only
 * rewrites the state field of successful getRound(uint256) answers to 1 (Open). Nothing else in the answer (root,
 * deadline, ...) or any other call is touched, and the test assertions stay the same. Call before page.goto and before
 * any other RPC route (Playwright checks the most recently added route first).
 */
const GET_ROUND_SELECTOR = "0x8f1327c0";
const ROUND_STATE_WORD = 5; // getRound returns (merkleRoot, deadline, addedBudget, priceCapBucket, winningBucket, state, ...)
export async function presentLiveRoundAsOpen(page: Page) {
  const openState = "0".repeat(63) + "1";
  const rewrite = (result: unknown) => {
    if (typeof result !== "string" || result.length < 2 + 64 * (ROUND_STATE_WORD + 1)) return result;
    const hex = result.slice(2);
    const at = 64 * ROUND_STATE_WORD;
    return "0x" + hex.slice(0, at) + openState + hex.slice(at + 64);
  };
  for (const rpc of RPCS)
    await page.route(rpc + "/**", async (route) => {
      const raw = route.request().postData() ?? "";
      if (!raw.includes(GET_ROUND_SELECTOR.slice(2)) || route.request().method() !== "POST") return route.fallback();
      const response = await route.fetch();
      let json: unknown;
      try {
        json = await response.json();
      } catch {
        return route.fulfill({ response });
      }
      const req = JSON.parse(raw);
      const fix = (q: { method?: string; params?: { data?: string }[] }, a: { result?: unknown } | undefined) => {
        if (q?.method === "eth_call" && (q.params?.[0]?.data ?? "").startsWith(GET_ROUND_SELECTOR) && a && "result" in a) a.result = rewrite(a.result);
      };
      if (Array.isArray(req) && Array.isArray(json)) req.forEach((q, i) => fix(q, (json as unknown[])[i] as never));
      else fix(req, json as never);
      return route.fulfill({ response, body: JSON.stringify(json), headers: { ...response.headers(), "content-type": "application/json" } });
    });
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
