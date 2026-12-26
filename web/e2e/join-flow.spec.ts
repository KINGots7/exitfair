import { expect, test } from "@playwright/test";
import { checkLayout, connect, fakeWallet, FAY, pinJoinClock, waitForRound, watchConsole } from "./helpers";
import { joinTestChain } from "./mocks";

// Offline round state: MockChain (e2e/mocks.ts joinTestChain) serves a fixed Open Round 4 with a fixed deadline and
// the root of the list the app stores for Round 4, and FAY has NOT joined there, so the choose / seal / final
// screens are reachable whatever the live round is. Encryption is REAL (browser + live Zama relayer: the mock's
// forward mode sends only the SDK's own ACL / verifier reads to the real chain). The test wallet refuses every
// signature and transaction, and Join is never clicked.

for (const vp of [
  { width: 360, height: 800 },
  { width: 1280, height: 800 },
]) {
  test(`listed wallet: choose, seal in browser, confirm final @ ${vp.width}px`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize(vp);
    const errors = watchConsole(page);
    const chain = joinTestChain({ forward: true });
    await chain.attach(page);
    page.on("request", (r) => {
      if ((r.postData() ?? "").includes("eth_sendRawTransaction")) throw new Error("a transaction was broadcast");
    });
    await fakeWallet(page, { address: FAY });
    await pinJoinClock(page);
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
    expect(chain.txs, "transactions sent").toEqual([]);
    expect(chain.methods).not.toContain("eth_sendRawTransaction");
    expect(errors).toEqual([]);
  });
}
