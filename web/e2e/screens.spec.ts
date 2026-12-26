import { expect, test, type Page } from "@playwright/test";
import { checkLayout, connect, fakeWallet, FAY, pinJoinClock, randomAddress, RPCS, waitForRound, watchConsole } from "./helpers";
import { joinTestChain, type MockChain } from "./mocks";

/**
 * Join screens run on MockChain (fixed Open Round 4, fixed deadline, stored Round 4 list root, pinned clock), so they
 * never depend on the live round. forward = real Zama SDK for the decrypt screen.
 */
async function joinPage(page: Page, opts: { joined?: string[]; forward?: boolean } = {}): Promise<MockChain> {
  const chain = joinTestChain(opts);
  await chain.attach(page);
  await pinJoinClock(page);
  return chain;
}

const VIEWPORTS = [
  { name: "360", width: 360, height: 800 },
  { name: "1280", width: 1280, height: 800 },
];

for (const vp of VIEWPORTS) {
  test.describe(`screens @ ${vp.name}px`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("join: no wallet", async ({ page }) => {
      const errors = watchConsole(page);
      await joinPage(page);
      await page.goto("/#join"); // Replay is the home page now; Join is #join
      await waitForRound(page);
      const err = page.getByTestId("error-message");
      await expect(err).toHaveAttribute("data-kind", "no-wallet");
      if (vp.width <= 640) {
        // Narrow viewport counts as a phone: open the page inside the MetaMask app, or copy the link.
        await expect(err).toContainText("Open this page in your wallet app");
        await expect(page.getByTestId("open-in-metamask")).toHaveText("Open in MetaMask");
        await expect(page.getByTestId("error-action")).toHaveText("Copy link");
      } else {
        await expect(err).toContainText("No wallet found");
        await expect(page.getByTestId("error-action")).toHaveText("Reload");
        await expect(page.getByTestId("open-in-metamask")).toHaveCount(0);
      }
      await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "empty");
      await expect(page.getByTestId("observer-count")).toHaveAttribute("data-status", /ok|error/);
      await expect(page.getByRole("heading", { name: "What ExitFair can't hide" })).toBeVisible();
      await checkLayout(page);
      expect(errors).toEqual([]);
    });

    test("join: wrong network (chain 0x38)", async ({ page }) => {
      const errors = watchConsole(page);
      await joinPage(page);
      await fakeWallet(page, { address: FAY, chainId: "0x38", switchable: true });
      await page.goto("/#join");
      await waitForRound(page);
      await connect(page);
      const err = page.getByTestId("error-message");
      await expect(err).toHaveAttribute("data-kind", "wrong-network");
      await expect(page.getByTestId("chain-status")).toHaveText("Wrong network (chain 56)");
      await expect(page.getByTestId("error-action")).toHaveText("Switch network");
      await checkLayout(page);
      // The switch action asks the wallet for chain 97; the page follows chainChanged.
      await page.getByTestId("error-action").click();
      await expect(page.getByTestId("chain-status")).toHaveText("BSC testnet");
      expect(errors).toEqual([]);
    });

    test("join: not on the list (random address)", async ({ page }) => {
      const errors = watchConsole(page);
      await joinPage(page);
      await fakeWallet(page, { address: randomAddress() });
      await page.goto("/#join");
      await waitForRound(page);
      await connect(page);
      const err = page.getByTestId("error-message");
      await expect(err).toHaveAttribute("data-kind", "not-listed");
      await expect(err).toContainText("address and claim size will be public");
      await expect(page.getByTestId("error-action")).toBeDisabled();
      await expect(page.getByTestId("error-action")).toContainText("next build");
      await expect(page.locator('[data-testid="eligibility"] [data-state]')).toHaveAttribute("data-state", "not-listed");
      await checkLayout(page);
      expect(errors).toEqual([]);
    });

    test("join: listed wallet without test BNB sees no gas", async ({ page }) => {
      const errors = watchConsole(page);
      const chain = await joinPage(page);
      chain.balance = 0n;
      await fakeWallet(page, { address: FAY });
      await page.goto("/#join");
      await waitForRound(page);
      await connect(page);
      await expect(page.locator('[data-testid="eligibility"] [data-state]')).toHaveAttribute("data-state", "listed");
      await expect(page.getByTestId("error-message")).toHaveAttribute("data-kind", "no-gas");
      await checkLayout(page);
      expect(errors).toEqual([]);
    });

    test("join: already joined goes straight to the capsule", async ({ page }) => {
      const errors = watchConsole(page);
      await joinPage(page, { joined: [FAY] });
      await fakeWallet(page, { address: FAY });
      await page.goto("/#join");
      await waitForRound(page);
      await connect(page);
      await expect(page.getByTestId("already-joined")).toBeVisible();
      await expect(page.getByTestId("decrypt-button")).toBeVisible();
      await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "joined");
      await expect(page.getByTestId("encrypt-button")).toHaveCount(0);
      await checkLayout(page);
      expect(errors).toEqual([]);
    });

    test("join: signature refused keeps the capsule sealed", async ({ page }) => {
      const errors = watchConsole(page);
      // FAY joined in the mock; her real handles + the SDK's reads come from the real chain (forward mode).
      await joinPage(page, { joined: [FAY], forward: true });
      await fakeWallet(page, { address: FAY }); // refuses eth_signTypedData_v4 with 4001
      await page.goto("/#join");
      await waitForRound(page);
      await connect(page);
      await expect(page.locator('[data-testid="sdk-status"]')).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
      await page.getByTestId("decrypt-button").click();
      const err = page.getByTestId("error-message");
      await expect(err).toHaveAttribute("data-kind", "rejected", { timeout: 90_000 });
      await expect(err).toContainText("You refused the signature");
      await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "joined");
      await checkLayout(page);
      expect(errors).toEqual([]);
    });

    for (const view of ["replay", "round"] as const) {
      test(`${view}: real screen`, async ({ page }) => {
        const errors = watchConsole(page);
        await page.goto(`/#${view}`);
        if (view === "replay") {
          await expect(page.getByTestId("replay-title")).toHaveText("Five people seal their lowest price");
          await expect(page.getByTestId("replay-recorded")).toContainText("Recorded on BSC testnet on 25 December 2026");
          await expect(page.getByTestId("replay-source")).toHaveAttribute("data-status", /live|saved|differs/, { timeout: 45_000 });
        } else {
          await expect(page.getByTestId("live-state")).toContainText("State: ", { timeout: 45_000 });
          await expect(page.getByTestId("live-age")).toContainText("Updated");
        }
        await expect(page.getByTestId(`nav-${view}`)).toHaveAttribute("aria-current", "page");
        await expect(page.getByRole("heading", { name: "What ExitFair can't hide" })).toBeVisible();
        await expect(page.getByTestId("observer-count")).toHaveAttribute("data-status", /ok|error/);
        await checkLayout(page);
        expect(errors).toEqual([]);
      });
    }
  });
}

test("headers: cross-origin isolated, no external font/CSS requests", async ({ page }) => {
  const assets: string[] = [];
  page.on("request", (r) => {
    if (["stylesheet", "font", "image"].includes(r.resourceType())) assets.push(r.url());
  });
  const res = await page.goto("/");
  const origin = new URL(page.url()).origin;
  expect(res?.headers()["cross-origin-opener-policy"]).toBe("same-origin");
  expect(res?.headers()["cross-origin-embedder-policy"]).toBe("require-corp");
  await waitForRound(page);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/Gabarito/i);
  expect(assets.filter((u) => new URL(u).origin !== origin && !u.startsWith("data:"))).toEqual([]);
});

test("observer count comes only from the chain", async ({ page }) => {
  await page.goto("/#join");
  const oc = page.getByTestId("observer-count");
  await expect(oc).toHaveAttribute("data-status", /ok|error/);
  const status = await oc.getAttribute("data-status");
  if (status === "ok") await expect(oc).toContainText(/Live count from the chain: \d+ observer/);
  else await expect(oc).toContainText("could not be read");
});

test("observer count read failure says so (never claims zero)", async ({ page }) => {
  // Only calls to the cUSDC token (observerCount) are made to fail, on every public RPC (they are fallbacks).
  for (const rpc of RPCS)
    await page.route(`${rpc}/**`, async (route) => {
      const body = route.request().postData() ?? "";
      if (body.includes('"eth_call"') && body.toLowerCase().includes("0xbd875fbc6048461f703691793049da082cef9e78")) {
        return route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "down" });
      }
      return route.continue();
    });
  await page.goto("/#join");
  const oc = page.getByTestId("observer-count");
  await expect(oc).toHaveAttribute("data-status", "error", { timeout: 60_000 });
  await expect(oc).toContainText("could not be read");
  await expect(oc).not.toContainText(/\b0 observers/);
});

test("public RPC down shows an error with a next action", async ({ page }) => {
  // Every public RPC is down (the read-only test wallet refuses eth_call, so the wallet fallback fails too).
  for (const rpc of RPCS)
    await page.route(`${rpc}/**`, (route) => route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "down" }));
  await fakeWallet(page, { address: FAY });
  await page.goto("/#join");
  await connect(page);
  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "rpc-down", { timeout: 90_000 });
  await expect(page.getByTestId("error-action")).toHaveText("Try again");
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", "error");
});
