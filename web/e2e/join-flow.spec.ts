import { expect, test } from "@playwright/test";
import { toFunctionSelector } from "viem";
import { checkLayout, connect, fakeWallet, FAY, pinClockBeforeDeadline, presentLiveRoundAsOpen, RPCS, waitForRound, watchConsole } from "./helpers";

// Every listed Round 3 wallet has already joined, so to exercise the choose / seal / final screens we make the
// page believe FAY has NOT joined by answering only hasEverJoined(FAY) with false. Encryption is REAL (browser +
// live Zama relayer). The test wallet refuses every signature and transaction, and Join is never clicked.
const HAS_EVER_JOINED = toFunctionSelector("hasEverJoined(address)");

for (const vp of [
  { width: 360, height: 800 },
  { width: 1280, height: 800 },
]) {
  test(`listed wallet: choose, seal in browser, confirm final @ ${vp.width}px`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize(vp);
    const errors = watchConsole(page);
    // On every public RPC: the app falls back between them (lib/rpc.ts).
    for (const rpc of RPCS)
      await page.route(`${rpc}/**`, async (route) => {
        const body = route.request().postData() ?? "";
        if (body.includes(HAS_EVER_JOINED.slice(2))) {
          const { id } = JSON.parse(body);
          return route.fulfill({
            status: 200,
            headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
            body: JSON.stringify({ jsonrpc: "2.0", id, result: "0x" + "0".repeat(64) }),
          });
        }
        return route.fallback(); // let presentLiveRoundAsOpen see the other calls
      });
    page.on("request", (r) => {
      if ((r.postData() ?? "").includes("eth_sendRawTransaction")) throw new Error("a transaction was broadcast");
    });
    await fakeWallet(page, { address: FAY });
    await presentLiveRoundAsOpen(page); // live Round 4 is Settled now; show it as Open for these pre-join screens
    await pinClockBeforeDeadline(page); // live Round 4 deadline has passed; exercise the pre-deadline screens
    await page.goto("/#join");
    await waitForRound(page);
    await connect(page);

    const capsule = page.getByTestId("capsule");
    await expect(page.locator('[data-testid="eligibility"] [data-state]')).toHaveAttribute("data-state", "listed");
    await expect(page.getByRole("heading", { name: /You have a spot in Round/ })).toBeVisible();
    await expect(page.getByText("$1,500")).toBeVisible();
    await expect(capsule).toHaveAttribute("data-capsule-state", "empty");
    await checkLayout(page);

    await page.getByTestId("choose-button").click();
    await expect(page.getByTestId("bucket-select")).toBeVisible();
    await expect(page.getByTestId("encrypt-button")).toBeDisabled();
    await expect(capsule).toHaveAttribute("data-capsule-state", "empty");
    await page.getByTestId("bucket-option-3").check();
    await expect(capsule).toHaveAttribute("data-capsule-state", "choosing");
    await expect(page.getByText("If you exit, you receive at least $225 for your $1,500 claim.")).toBeVisible();
    await checkLayout(page);

    await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
    await page.getByTestId("encrypt-button").click();
    // Capsule closes ONLY when the real encryption promise resolves.
    await expect(page.getByTestId("final-checkbox")).toBeVisible({ timeout: 240_000 });
    await expect(page.getByTestId("encrypt-status")).toHaveAttribute("data-state", "done");
    await expect(capsule).toHaveAttribute("data-capsule-state", "sealed");
    await expect(page.getByTestId("join-button")).toBeDisabled();
    await page.getByTestId("final-checkbox").check();
    await expect(page.getByTestId("join-button")).toBeEnabled();
    await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "idle");
    await checkLayout(page);

    // Changing the price throws the seal away: the capsule goes back to its true state.
    await page.getByTestId("change-price-button").click();
    await expect(capsule).toHaveAttribute("data-capsule-state", "choosing");
    await expect(capsule).toHaveAttribute("data-capsule-pulses", "0");
    expect(errors).toEqual([]);
  });
}
