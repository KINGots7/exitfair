// Part 4 Step 1: home page "Open a real payout. No wallet needed." Offline and deterministic: the public RPC is
// answered by MockChain, every other external request is answered 503 and must not happen, and Zama is replaced by
// the build-time-gated stand-in of lib/e2e.ts (demoDecrypt), driven per test through window.__demo. The real
// permit file (public/demo/cole-permit.json) is fetched by the app and checked; its signer / contract reach the stand-in.
// Runs in the "chrome" and "webkit" projects (playwright.config.ts).
import { expect, test, type Page } from "@playwright/test";
import { checkLayout, connect, waitForRound, watchConsole } from "./helpers";
import { FAY, handlesOf, installMockWallet, MockChain } from "./mocks";
import { PAYOUT_INTRO } from "../lib/demo-payout";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");

const COLE = "0xE7c28bFA19f7Cac87B932B978f3f4c7e9766c4c4";
const EXITFAIR = "0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7";
const COLE_LAST = "0x94a4ed301024c03b3b73edf78f8adf3b1bde7ee6a9ff00000000000000610500";
const ACL_MSG = `User ${COLE} is not authorized to decrypt handle 0x8617cb1f681ebb867d0ba8d7a557c6bb31b7f28209ff00000000000000610500!\nVersion: @fhevm/sdk@0.13.9`;

/** "acl-*": the BSC testnet access-list read fails / hangs; the others happen after it answered (the Zama relayer). */
type Mode = "ok" | "hang" | "down" | "429" | "503" | "refuse" | "acl-hang" | "acl-down" | "acl-429";
type DemoCfg = { cole?: Mode; drew?: Mode; slowMs?: number; timeoutMs?: number };

/** Installs the Zama stand-in for the demo (after installMockWallet when both are used: it merges its hooks). */
async function installDemo(page: Page, cfg: DemoCfg = {}) {
  await page.addInitScript(
    ({ cfg, ACL_MSG, COLE_LAST }) => {
      type Who = "cole" | "drew";
      const w = window as unknown as { __EXITFAIR_E2E__?: Record<string, unknown>; __demo: unknown; __seen: string[] };
      const state = {
        mode: { cole: cfg.cole ?? "ok", drew: cfg.drew ?? "refuse" } as Record<Who, string>,
        calls: [] as { who: Who; signer: string; contracts: string[]; handles: string[] }[],
        waiting: [] as (() => void)[],
        /** Values Cole's next answers use (to tell an abandoned attempt's late answer from the new one). */
        values: { last: "1200000000", left: "0", min: "8" },
        release() {
          state.waiting.splice(0).forEach((f) => f());
        },
      };
      w.__demo = state;
      const hooks = (w.__EXITFAIR_E2E__ ??= {});
      if (cfg.slowMs) hooks.demoSlowMs = cfg.slowMs;
      if (cfg.timeoutMs) hooks.demoTimeoutMs = cfg.timeoutMs;
      const fail = (name: string, message: string, extra: Record<string, unknown> = {}) => Object.assign(name === "TypeError" ? new TypeError(message) : Object.assign(new Error(message), { name }), extra);
      hooks.demoDecrypt = async (handles: string[], permit: { signer: string; contracts: string[] }, bsc: { start(): void; end(answered: boolean): void }) => {
        const who: Who = handles[0].toLowerCase() === COLE_LAST ? "cole" : "drew";
        state.calls.push({ who, signer: permit.signer, contracts: permit.contracts, handles });
        let mode = state.mode[who];
        // 1. The ACL read on BSC testnet (like the SDK: before the relayer is asked).
        bsc.start();
        if (mode === "acl-hang") {
          await new Promise<void>((r) => state.waiting.push(r));
          mode = "ok";
        }
        if (mode === "acl-down") {
          bsc.end(false);
          throw fail("HttpRequestError", "HTTP request failed. Status: 503 URL: https://bsc-testnet.example/", { status: 503 });
        }
        if (mode === "acl-429") {
          bsc.end(false);
          throw fail("HttpRequestError", "HTTP request failed. Status: 429 Too Many Requests", { status: 429 });
        }
        bsc.end(true);
        // 2. The Zama relayer.
        if (mode === "hang") {
          await new Promise<void>((r) => state.waiting.push(r));
          mode = "ok";
        }
        const values = { ...state.values }; // read when answering: a late answer carries the values set by then
        if (mode === "down") throw fail("TypeError", "Failed to fetch");
        if (mode === "429") throw fail("RelayerRequestFailedError", "Relayer request failed: Too Many Requests", { statusCode: 429 });
        if (mode === "503") throw fail("RelayerRequestFailedError", "Relayer request failed: Service Unavailable", { statusCode: 503 });
        if (mode === "refuse" || who === "drew") throw fail("AclUserDecryptionError", ACL_MSG);
        return { [handles[0]]: values.last, [handles[1]]: values.left, [handles[2]]: values.min };
      };
      // Every text ever rendered, to prove something NEVER appeared (not just "not now").
      const seen: string[] = [];
      w.__seen = seen;
      new MutationObserver(() => {
        const t = document.body?.innerText ?? "";
        if (seen[seen.length - 1] !== t) seen.push(t);
      }).observe(document, { subtree: true, childList: true, characterData: true });
    },
    { cfg, ACL_MSG, COLE_LAST },
  );
}

const demo = <T,>(page: Page, f: string) => page.evaluate((f) => (window as unknown as { __demo: Record<string, unknown> }).__demo[f], f) as Promise<T>;
const setMode = (page: Page, who: "cole" | "drew", m: Mode) => page.evaluate(([who, m]) => ((window as unknown as { __demo: { mode: Record<string, string> } }).__demo.mode[who] = m), [who, m] as const);
const release = (page: Page) => page.evaluate(() => (window as unknown as { __demo: { release(): void } }).__demo.release());
const calls = (page: Page) => demo<{ who: string; signer: string; contracts: string[] }[]>(page, "calls");
const sdkLoads = (page: Page) => page.evaluate(() => (window as unknown as { __EXITFAIR_E2E__?: { sdkLoads?: number } }).__EXITFAIR_E2E__?.sdkLoads ?? 0);
const everShown = (page: Page) => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen.join("\n----\n"));

async function setup(page: Page, cfg: DemoCfg = {}, opts: { wallet?: boolean; joined?: string[] } = {}) {
  const errors = watchConsole(page);
  const chain = new MockChain({ joined: opts.joined ?? [] });
  chain.history = true;
  await chain.attach(page);
  if (opts.wallet) await installMockWallet(page, { decryptValues: { [handlesOf(FAY).minBucket]: "3", [handlesOf(FAY).remainingClaim]: "15000000" } });
  await installDemo(page, cfg);
  const permitRequests: number[] = [];
  page.on("request", (r) => r.url().endsWith("/demo/cole-permit.json") && permitRequests.push(Date.now()));
  return { errors, chain, permitRequests };
}

async function finish(page: Page, s: { errors: string[]; chain: MockChain }) {
  expect(s.chain.external, "requests that left the machine").toEqual([]);
  expect(s.errors, "console errors").toEqual([]);
}

/** Home page -> top button -> the section. */
async function gotoSection(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("replay-view")).toBeVisible();
  await page.getByTestId("open-payout-top").click();
  const h = page.getByRole("heading", { name: "Open a real payout. No wallet needed." });
  await expect(h).toBeInViewport();
  await expect(h).toBeFocused();
}

async function openCole(page: Page) {
  await page.getByTestId("payout-open-cole").click();
  await expect(page.getByTestId("payout-cole")).toHaveAttribute("data-state", "live");
}

const cole = (page: Page) => page.getByTestId("payout-cole");

test.describe("phone 390x844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("success: sealed values, honest progress, live open of Cole's payout, then Drew refused", async ({ page }) => {
    const s = await setup(page, { cole: "hang" });
    await gotoSection(page);
    // The Replay is still on the page, above the section.
    await expect(page.getByTestId("replay-title")).toBeAttached();
    await expect(page.getByTestId("payout-intro")).toHaveText("This is Cole's payout from Round 6, stored encrypted on BSC testnet. Outsiders see only the encrypted values.");
    await expect(page.getByTestId("payout-intro")).toBeVisible();
    for (const [id, k, h] of [
      ["payout-received", "Received in Round 6", "0x94a4ed…610500"],
      ["payout-claim-left", "Claim left", "0x00f4bf…610500"],
      ["payout-lowest-price", "Lowest price", "0x6916ab…610200"],
    ]) {
      const row = page.getByTestId(id);
      await expect(row.locator("dt")).toHaveText(k);
      await expect(row.locator("code")).toHaveText(h);
      await expect(row.getByRole("img", { name: "encrypted" })).toBeVisible();
    }
    await expect(page.getByTestId("payout-capsule")).toHaveAttribute("data-open", "false");
    // Nothing of Zama's, and no permit, before the tap (the page has gone idle by now).
    await page.waitForTimeout(1500);
    expect(await sdkLoads(page)).toBe(0);
    expect(s.permitRequests).toEqual([]);

    await page.getByTestId("payout-open-cole").click();
    await expect(page.getByTestId("payout-cole-progress")).toContainText("Asking Zama…");
    await expect(page.getByTestId("payout-cole-seconds")).toHaveText(/^\d+ s$/);
    await expect(page.getByTestId("payout-open-cole")).toBeDisabled();
    await expect(page.getByTestId("payout-cole-seconds")).toHaveText(/^[1-9]\d* s$/, { timeout: 5_000 });
    expect(await sdkLoads(page)).toBe(1);
    expect(s.permitRequests.length).toBe(1);
    await release(page);

    await expect(cole(page)).toHaveAttribute("data-state", "live");
    await expect(cole(page)).toHaveAttribute("data-source", "live");
    await expect(page.getByTestId("payout-received")).toHaveAttribute("data-value", "$1,200");
    await expect(page.getByTestId("payout-claim-left")).toHaveAttribute("data-value", "$0");
    await expect(page.getByTestId("payout-lowest-price")).toHaveAttribute("data-value", "40¢");
    await expect(page.getByTestId("payout-received").locator(".rev")).toHaveText("$1,200");
    await expect(page.getByTestId("payout-capsule")).toHaveAttribute("data-open", "true");
    await expect(page.getByTestId("payout-cole-when")).toContainText("Decrypted live by Zama just now");
    await expect(page.getByTestId("payout-cole-when").locator("time")).toHaveText(/^\d\d:\d\d:\d\d$/);
    await expect(page.getByTestId("payout-cole-title")).toBeFocused();
    // The intro stays, unchanged, once the values are open.
    await expect(page.getByTestId("payout-intro")).toHaveText(PAYOUT_INTRO);
    await expect(page.getByTestId("payout-intro")).toBeVisible();
    // The real shipped permit was loaded: Cole's signature, ExitFair only.
    expect(await calls(page)).toEqual([expect.objectContaining({ who: "cole", signer: COLE, contracts: [EXITFAIR] })]);

    await page.getByTestId("payout-try-drew").click();
    const r = page.getByTestId("payout-drew-result");
    await expect(r).toHaveAttribute("data-result", "refused");
    await expect(r).toHaveAttribute("data-source", "live");
    await expect(r.locator("b")).toHaveText("Refused.");
    await expect(r).toContainText("Cole's permission can't open Drew's payout. Only Drew's wallet can.");
    await expect(r).toContainText("Checked against the access list on BSC testnet");
    await expect(r).toBeFocused();
    await expect(r).toBeInViewport();
    // The raw error is behind "Technical details".
    const raw = page.getByTestId("payout-drew-raw");
    await expect(raw).toBeHidden();
    await r.getByText("Technical details").click();
    await expect(raw).toBeVisible();
    await expect(raw).toContainText("AclUserDecryptionError");
    await expect(raw).toContainText("is not authorized to decrypt handle");
    expect((await calls(page)).map((c) => c.who)).toEqual(["cole", "drew"]);
    expect((await calls(page))[1]).toMatchObject({ signer: COLE, contracts: [EXITFAIR] });

    await expect(page.getByTestId("payout-label")).toHaveText(
      "Cole and Drew are test wallets with made-up names. Cole signed a read-only permission for this demo. It can't move money. A real person's values open only with their own wallet.",
    );
    await expect(page.getByTestId("payout-link-tx")).toHaveAttribute("href", "https://testnet.bscscan.com/tx/0xeeca709e2c0eddea758d3bcd89e934414e35a6b68e53a5d876595d035db25b53");
    await expect(page.getByTestId("payout-link-contract")).toHaveAttribute("href", `https://testnet.bscscan.com/address/${EXITFAIR}`);
    await expect(page.getByTestId("payout-link-source")).toHaveAttribute("href", `https://repo.sourcify.dev/97/${EXITFAIR}`);
    expect(await everShown(page)).not.toMatch(/Recorded result/);
    await checkLayout(page);
    await finish(page, s);
  });

  test("slow: says so, offers Try again and a recorded result clearly labelled; a late answer of an abandoned try is ignored", async ({ page }) => {
    const s = await setup(page, { cole: "hang", slowMs: 1200 });
    await gotoSection(page);
    await page.getByTestId("payout-open-cole").click();
    const slow = page.getByTestId("payout-cole-slow");
    await expect(slow).toContainText("Zama is slow right now.");
    await expect(page.getByTestId("payout-cole-progress")).toContainText("Asking Zama…");

    // Recorded result: labelled, with its date, never "live".
    await slow.getByTestId("payout-cole-recorded").click();
    await expect(cole(page)).toHaveAttribute("data-source", "recorded");
    await expect(page.getByTestId("payout-cole-when")).toContainText("Recorded result, not live.");
    await expect(page.getByTestId("payout-cole-when")).toContainText("31 Dec 2026, 00:37 UTC");
    await expect(page.getByTestId("payout-received")).toHaveAttribute("data-value", "$1,200");
    await expect(page.getByTestId("payout-intro")).toHaveText(PAYOUT_INTRO);
    await release(page); // the abandoned attempt answers late: ignored
    await page.waitForTimeout(300);
    await expect(cole(page)).toHaveAttribute("data-source", "recorded");
    expect(await everShown(page)).not.toMatch(/Decrypted live/);

    // Try live again; it hangs; Try again abandons it; the new one answers with other values first.
    await page.getByTestId("payout-cole-retry").click();
    await expect(slow).toBeVisible();
    await setMode(page, "cole", "ok");
    await slow.getByTestId("payout-cole-retry").click();
    await expect(cole(page)).toHaveAttribute("data-source", "live");
    await page.evaluate(() => ((window as unknown as { __demo: { values: Record<string, string> } }).__demo.values = { last: "999000000", left: "1", min: "2" }));
    await release(page); // the abandoned attempt answers late with other values: must not replace the live result
    await page.waitForTimeout(300);
    await expect(page.getByTestId("payout-received")).toHaveAttribute("data-value", "$1,200");
    await finish(page, s);
  });

  test("down: 'Zama could not be reached', not a refusal, Try again works", async ({ page }) => {
    const s = await setup(page, { cole: "down" });
    await gotoSection(page);
    await page.getByTestId("payout-open-cole").click();
    const e = page.getByTestId("payout-cole-error");
    await expect(e).toHaveAttribute("data-kind", "down");
    await expect(e).toContainText("Zama could not be reached.");
    await expect(e).toContainText("This is not a refusal.");
    await expect(e).toBeFocused();
    await expect(e).toBeInViewport();
    await expect(page.getByTestId("payout-cole-raw")).toBeHidden();
    await setMode(page, "cole", "ok");
    await e.getByTestId("payout-cole-retry").click();
    await expect(cole(page)).toHaveAttribute("data-source", "live");
    expect(await everShown(page)).not.toMatch(/Refused/);
    // a 503 from the relayer is "down" too
    await finish(page, s);
  });

  test("relayer 503 is down, 429 is rate-limited; recorded result is labelled as recorded", async ({ page }) => {
    const s = await setup(page, { cole: "503" });
    await gotoSection(page);
    await page.getByTestId("payout-open-cole").click();
    await expect(page.getByTestId("payout-cole-error")).toHaveAttribute("data-kind", "down");
    await setMode(page, "cole", "429");
    await page.getByTestId("payout-cole-retry").click();
    const e = page.getByTestId("payout-cole-error");
    await expect(e).toHaveAttribute("data-kind", "rate-limited");
    await expect(e).toContainText("Zama is busy (rate-limited).");
    await expect(e).toContainText("This is not a refusal.");
    await e.getByText("Technical details").click();
    await expect(page.getByTestId("payout-cole-raw")).toContainText("HTTP 429");
    await e.getByTestId("payout-cole-recorded").click();
    await expect(cole(page)).toHaveAttribute("data-source", "recorded");
    await expect(page.getByTestId("payout-cole-when")).toContainText("Recorded result, not live.");
    // Drew from the recorded state: the real check still runs (live refusal).
    await page.getByTestId("payout-try-drew").click();
    await expect(page.getByTestId("payout-drew-result")).toHaveAttribute("data-source", "live");
    expect(await everShown(page)).not.toMatch(/Decrypted live/);
    await finish(page, s);
  });

  test("timeout: no answer within the limit is 'too slow', with Try again and the recorded result", async ({ page }) => {
    const s = await setup(page, { cole: "hang", timeoutMs: 1500, slowMs: 60_000 });
    await gotoSection(page);
    await page.getByTestId("payout-open-cole").click();
    const e = page.getByTestId("payout-cole-error");
    await expect(e).toHaveAttribute("data-kind", "timeout");
    await expect(e).toContainText("Zama is too slow right now.");
    await expect(e.getByTestId("payout-cole-retry")).toBeVisible();
    await expect(e.getByTestId("payout-cole-recorded")).toBeVisible();
    await release(page);
    await page.waitForTimeout(300);
    await expect(cole(page)).toHaveAttribute("data-state", "failed"); // the late answer does not count
    await finish(page, s);
  });

  test("Drew: BSC testnet (ACL read) failure says BSC testnet, not Zama, and is not a refusal; Try again then shows the real refusal", async ({ page }) => {
    const s = await setup(page, { drew: "acl-down" });
    await gotoSection(page);
    await openCole(page);
    await page.getByTestId("payout-try-drew").click();
    const r = page.getByTestId("payout-drew-result");
    await expect(r).toHaveAttribute("data-result", "failed");
    await expect(r).toHaveAttribute("data-kind", "down");
    await expect(r).toHaveAttribute("data-source", "bsc");
    await expect(r).toContainText("BSC testnet didn't answer.");
    await expect(r).toContainText("This is not a refusal.");
    await expect(r).not.toContainText("Zama");
    expect(await everShown(page)).not.toMatch(/Refused/);
    await setMode(page, "drew", "acl-429");
    await r.getByTestId("payout-drew-retry").click();
    await expect(r).toHaveAttribute("data-kind", "rate-limited");
    await expect(r).toHaveAttribute("data-source", "bsc");
    await expect(r).toContainText("BSC testnet is busy (rate-limited).");
    await expect(r).not.toContainText("Zama");
    expect(await everShown(page)).not.toMatch(/Refused/);
    // Recorded refusal: labelled as recorded.
    await r.getByTestId("payout-drew-recorded").click();
    await expect(r).toHaveAttribute("data-source", "recorded");
    await expect(r).toContainText("Recorded result, not live (31 Dec 2026, 00:37 UTC)");
    await setMode(page, "drew", "refuse");
    await r.getByTestId("payout-drew-retry").click();
    await expect(r).toHaveAttribute("data-result", "refused");
    await expect(r).toHaveAttribute("data-source", "live");
    await finish(page, s);
  });

  test("Drew: a failure of the Zama relayer call itself keeps the Zama wording", async ({ page }) => {
    const s = await setup(page, { drew: "down" });
    await gotoSection(page);
    await openCole(page);
    await page.getByTestId("payout-try-drew").click();
    const r = page.getByTestId("payout-drew-result");
    await expect(r).toHaveAttribute("data-kind", "down");
    await expect(r).toHaveAttribute("data-source", "zama");
    await expect(r).toContainText("Zama could not be reached.");
    await expect(r).not.toContainText("BSC testnet didn't answer");
    await setMode(page, "drew", "429");
    await r.getByTestId("payout-drew-retry").click();
    await expect(r).toHaveAttribute("data-kind", "rate-limited");
    await expect(r).toContainText("Zama is busy (rate-limited).");
    expect(await everShown(page)).not.toMatch(/Refused/);
    await finish(page, s);
  });

  test("Drew: 'Checking Cole's permission on BSC testnet…'; a slow / timed-out ACL read says BSC testnet", async ({ page }) => {
    const s = await setup(page, { drew: "acl-hang", slowMs: 1200, timeoutMs: 4000 });
    await gotoSection(page);
    await openCole(page);
    await page.getByTestId("payout-try-drew").click();
    await expect(page.getByTestId("payout-drew-progress")).toContainText("Checking Cole's permission on BSC testnet…");
    const slow = page.getByTestId("payout-drew-slow");
    await expect(slow).toHaveAttribute("data-source", "bsc");
    await expect(slow).toContainText("BSC testnet is slow right now.");
    const r = page.getByTestId("payout-drew-result");
    await expect(r).toHaveAttribute("data-kind", "timeout");
    await expect(r).toHaveAttribute("data-source", "bsc");
    await expect(r).toContainText("BSC testnet is too slow right now.");
    await r.getByText("Technical details").click();
    await expect(page.getByTestId("payout-drew-raw")).toContainText("No answer from BSC testnet (access list) in 4 s.");
    const shown = await everShown(page);
    expect(shown).not.toMatch(/Asking Zama with Cole/);
    expect(shown).not.toMatch(/Zama is slow|Zama is too slow|Refused/);
    await release(page);
    await finish(page, s);
  });

  test("Cole: a failed / slow ACL read on BSC testnet says BSC testnet; a slow relayer still says Zama", async ({ page }) => {
    const s = await setup(page, { cole: "acl-down", slowMs: 1200 });
    await gotoSection(page);
    await page.getByTestId("payout-open-cole").click();
    const e = page.getByTestId("payout-cole-error");
    await expect(e).toHaveAttribute("data-kind", "down");
    await expect(e).toHaveAttribute("data-source", "bsc");
    await expect(e).toContainText("BSC testnet didn't answer.");
    await expect(e).toContainText("This is not a refusal.");
    await setMode(page, "cole", "acl-hang");
    await e.getByTestId("payout-cole-retry").click();
    const slow = page.getByTestId("payout-cole-slow");
    await expect(slow).toHaveAttribute("data-source", "bsc");
    await expect(slow).toContainText("BSC testnet is slow right now.");
    await setMode(page, "cole", "hang"); // the next try: ACL answers, the relayer hangs
    await slow.getByTestId("payout-cole-retry").click();
    await expect(slow).toHaveAttribute("data-source", "zama");
    await expect(slow).toContainText("Zama is slow right now.");
    await setMode(page, "cole", "ok");
    await slow.getByTestId("payout-cole-retry").click();
    await expect(cole(page)).toHaveAttribute("data-source", "live");
    await release(page);
    await finish(page, s);
  });

  test("double taps are blocked: one decrypt for Cole, one check for Drew", async ({ page }) => {
    const s = await setup(page);
    await gotoSection(page);
    await page.getByTestId("payout-open-cole").dblclick();
    await expect(cole(page)).toHaveAttribute("data-state", "live");
    await page.getByTestId("payout-try-drew").dblclick();
    await expect(page.getByTestId("payout-drew-result")).toHaveAttribute("data-result", "refused");
    await page.waitForTimeout(300);
    expect((await calls(page)).map((c) => c.who)).toEqual(["cole", "drew"]);
    await finish(page, s);
  });

  test("expired permit: after 1 Mar 2027 it says the permission ended and offers only the recorded result", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2027-03-02T12:00:00Z"));
    const s = await setup(page);
    await gotoSection(page);
    const e = page.getByTestId("payout-cole-error");
    await expect(e).toHaveAttribute("data-kind", "expired");
    await expect(e).toContainText("The demo permission has ended.");
    await expect(e).toContainText("1 Mar 2027");
    await expect(page.getByTestId("payout-open-cole")).toHaveCount(0);
    await e.getByTestId("payout-cole-recorded").click();
    await expect(cole(page)).toHaveAttribute("data-source", "recorded");
    await expect(page.getByTestId("payout-cole-retry")).toHaveCount(0);
    const r = page.getByTestId("payout-drew-result");
    await expect(r).toHaveAttribute("data-kind", "expired");
    await r.getByTestId("payout-drew-recorded").click();
    await expect(r).toHaveAttribute("data-source", "recorded");
    expect(await calls(page)).toEqual([]);
    expect(await sdkLoads(page)).toBe(0);
    expect(s.permitRequests).toEqual([]);
    expect(await everShown(page)).not.toMatch(/Decrypted live/);
    await finish(page, s);
  });
});

test("installed wallet is never called, and Join decrypt with a connected wallet still works", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const s = await setup(page, {}, { wallet: true, joined: [FAY] });
  // Connect on Join and open the capsule (wallet-bound decrypt, stand-in).
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  await page.getByTestId("decrypt-button").click();
  await expect(page.getByTestId("decrypted-min-bucket")).toBeVisible();
  const before = await page.evaluate(() => [...(window as unknown as { __fw: { calls: string[] } }).__fw.calls]);

  // Home page demo, wallet installed and connected: no wallet request at all.
  await page.getByTestId("nav-replay").click();
  await page.getByTestId("open-payout-top").click();
  await openCole(page);
  await page.getByTestId("payout-try-drew").click();
  await expect(page.getByTestId("payout-drew-result")).toHaveAttribute("data-result", "refused");
  const during = await page.evaluate(() => [...(window as unknown as { __fw: { calls: string[] } }).__fw.calls]);
  const added = during.slice(before.length);
  expect(added.filter((m) => /requestAccounts|sign|sendTransaction|switch|addEthereumChain|wallet_/.test(m)), "wallet prompts").toEqual([]);

  // Back on Join: same wallet, still connected, decrypt still works.
  await page.getByTestId("nav-join").click();
  await expect(page.getByTestId("wallet-address")).toBeVisible();
  await page.getByTestId("reseal-button").click();
  await page.getByTestId("decrypt-button").click();
  await expect(page.getByTestId("decrypted-min-bucket")).toBeVisible();
  // Fund still sees the same connected wallet.
  await page.getByTestId("footer-fund").click();
  await expect(page.getByTestId("fund-tab")).toBeVisible();
  await finish(page, s);
});

/**
 * Like a protected Vercel preview: /demo/cole-permit.json is served only to a request that carries the share / bypass
 * cookie; without it the answer is a 302 to a cross-origin login (vercel.com/sso-api), which the browser can't follow
 * (CORS). The app must fetch the permit with same-origin credentials, so the cookie goes with it.
 */
const WEBKIT_ROUTE_LIMIT = "Playwright WebKit can't fulfill a route with a 302 and doesn't show the Cookie header to routes, so it can't stand in for Vercel's protection; Chrome runs these";
async function protectPermit(page: Page) {
  const seen: { cookie: boolean }[] = [];
  await page.route("**/demo/cole-permit.json", async (route) => {
    const cookie = (await route.request().headerValue("cookie")) ?? "";
    const ok = /(^|;\s*)_vercel_jwt=preview-share/.test(cookie);
    seen.push({ cookie: ok });
    if (ok) return route.fallback(); // the real file from the app server
    return route.fulfill({ status: 302, headers: { location: "https://vercel.com/sso-api?url=permit" }, body: "" });
  });
  return seen;
}

test("protected preview: the permit request carries the share cookie, so Cole opens live", async ({ page, context, baseURL }) => {
  test.skip(test.info().project.name === "webkit", WEBKIT_ROUTE_LIMIT);
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addCookies([{ name: "_vercel_jwt", value: "preview-share", url: baseURL! }]);
  const s = await setup(page);
  const seen = await protectPermit(page);
  await gotoSection(page);
  await openCole(page);
  await expect(cole(page)).toHaveAttribute("data-source", "live");
  await page.getByTestId("payout-try-drew").click();
  await expect(page.getByTestId("payout-drew-result")).toHaveAttribute("data-result", "refused");
  expect(seen).toEqual([{ cookie: true }]); // loaded once, with the cookie
  await finish(page, s); // nothing went to the cross-origin login
});

test("protected preview without the share cookie: the permit can't load; said honestly, not a refusal, not live", async ({ page }) => {
  test.skip(test.info().project.name === "webkit", WEBKIT_ROUTE_LIMIT);
  await page.setViewportSize({ width: 390, height: 844 });
  const s = await setup(page);
  const seen = await protectPermit(page);
  await gotoSection(page);
  await page.getByTestId("payout-open-cole").click();
  const e = page.getByTestId("payout-cole-error");
  await expect(e).toHaveAttribute("data-kind", "other");
  await expect(e).toContainText("This is not a refusal.");
  await e.getByText("Technical details").click();
  await expect(page.getByTestId("payout-cole-raw")).toContainText("The demo permission file did not load");
  expect(seen).toEqual([{ cookie: false }]);
  expect(await calls(page)).toEqual([]); // Zama was never asked
  expect(await everShown(page)).not.toMatch(/Decrypted live|Refused/);
  // The only request that left the machine is the blocked login redirect (answered offline by MockChain).
  expect(s.chain.external.every((u) => u.startsWith("https://vercel.com/sso-api"))).toBe(true);
});

test("no wallet installed: works the same (window.ethereum absent)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const s = await setup(page);
  await gotoSection(page);
  expect(await page.evaluate(() => typeof (window as unknown as { ethereum?: unknown }).ethereum)).toBe("undefined");
  await openCole(page);
  await page.getByTestId("payout-try-drew").click();
  await expect(page.getByTestId("payout-drew-result")).toHaveAttribute("data-result", "refused");
  await checkLayout(page);
  await finish(page, s);
});

for (const vp of [
  { width: 320, height: 700 },
  { width: 1280, height: 800 },
]) {
  test(`layout ${vp.width}x${vp.height}: no sideways scroll, 44px targets, sealed and opened`, async ({ page }) => {
    await page.setViewportSize(vp);
    const s = await setup(page, { drew: "down" });
    await gotoSection(page);
    await checkLayout(page);
    await openCole(page);
    await page.getByTestId("payout-try-drew").click();
    await expect(page.getByTestId("payout-drew-result")).toHaveAttribute("data-result", "failed");
    await page.getByTestId("payout-drew-result").getByText("Technical details").click();
    await checkLayout(page);
    // Every card fits inside the screen.
    const over = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("[data-testid=payout-demo] *")].filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).map((el) => el.className || el.tagName),
    );
    expect(over).toEqual([]);
    await finish(page, s);
  });
}

test.describe("reduced motion and keyboard", () => {
  test.use({ reducedMotion: "reduce", viewport: { width: 390, height: 844 } });
  test("top button jumps instantly; keyboard alone opens Cole's payout and moves focus to the result", async ({ page }) => {
    const s = await setup(page);
    await page.goto("/");
    await page.getByTestId("open-payout-top").focus();
    await page.keyboard.press("Enter");
    const h = page.getByRole("heading", { name: "Open a real payout. No wallet needed." });
    await expect(h).toBeFocused();
    await expect(h).toBeInViewport(); // instant: no smooth scroll with reduced motion
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".pcap i")!).transitionDuration)).toMatch(/^0s|1e-05s$/);
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("payout-open-cole")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(cole(page)).toHaveAttribute("data-state", "live");
    await expect(page.getByTestId("payout-cole-title")).toBeFocused();
    await expect(page.getByTestId("payout-cole-title")).toHaveText("Cole's payout, opened");
    await expect(page.getByTestId("payout-capsule")).toHaveAttribute("aria-label", "Cole's capsule, open");
    await finish(page, s);
  });
});
