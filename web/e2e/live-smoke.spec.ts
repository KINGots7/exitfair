// The ONE live smoke test: real public BSC testnet RPCs, no wallet, no signing, no transactions. Read-only, and it
// passes in ANY round state (Open, Joining closed, Finding the price, Paying out, Finished, No price, Cancelled):
// it never asserts a particular round id or state, only that the page reads a round and shows it without a fatal
// error. Every other Join test runs on MockChain (e2e/mocks.ts) with a fixed round.
import { expect, test } from "@playwright/test";
import { watchConsole } from "./helpers";

const ANY_LIVE_STATE = /^(open|joining-closed|finding-price|paying-out|finished|no-price|cancelled)$/;

test("live smoke (read-only, any round state): Live round and Join show a round number and a state", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = watchConsole(page);
  const writes: string[] = [];
  page.on("request", (r) => {
    const body = r.postData() ?? "";
    if (/eth_sendRawTransaction|eth_sendTransaction|eth_sign/.test(body)) writes.push(body.slice(0, 80));
  });

  await page.goto("/#round");
  const st = page.getByTestId("live-state");
  await expect(st).toHaveAttribute("data-state", ANY_LIVE_STATE, { timeout: 60_000 });
  await expect(st).toHaveText(/^State: \S/);
  await expect(page.getByTestId("live-round-id")).toHaveText(/^[1-9]\d*$/);
  await expect(page.getByTestId("live-title")).toContainText(/Round \d+/);
  await expect(page.getByTestId("live-count")).toHaveText(/^\d+$/);
  await expect(page.getByTestId("live-age")).toContainText("Updated");
  await expect(page.getByTestId("live-error")).toHaveCount(0);

  await page.getByTestId("nav-join").click();
  await expect(page.getByTestId("round-id")).toHaveText(/^[1-9]\d*$/, { timeout: 60_000 });
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", /^[1-5]$/);

  expect(writes, "write requests").toEqual([]);
  expect(errors, "console errors").toEqual([]);
});
