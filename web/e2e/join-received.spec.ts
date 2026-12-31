// Join capsule "Received in Round X" (lib/payout-round.ts): the payout round comes from public getRound(R).settleCursor
// vs the wallet's participantList index; the line under the values appears only after the person opened them.
// Offline: MockChain answers the RPC, the Zama SDK is the build-gated stand-in of lib/e2e.ts.
import { expect, test, type Page } from "@playwright/test";
import { checkLayout, connect, waitForRound, watchConsole } from "./helpers";
import { everShown, FAY, handlesOf, installMockWallet, MockChain } from "./mocks";
import { RECEIVED_SOLD_EARLIER } from "../lib/payout-round";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");

const JOIN = 'section[aria-labelledby="join-h"]';
const FAY_INDEX = 5n; // default MockChain participantList: ada, ben, chi, dee, eli, fay

type Case = { paid: boolean; cursors: Record<string, bigint>; remaining: string; payout: string; live?: { id: bigint; state: number } };

async function open(page: Page, c: Case) {
  const errors = watchConsole(page);
  const chain = new MockChain({ joined: [FAY] });
  chain.live = c.live ?? { id: 6n, state: 1 };
  chain.settleCursors = c.cursors;
  if (c.paid) chain.paid.add(FAY.toLowerCase());
  await chain.attach(page);
  const h = handlesOf(FAY);
  await installMockWallet(page, { decryptValues: { [h.minBucket]: "3", [h.remainingClaim]: c.remaining, [h.payout]: c.payout } });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByTestId("already-joined")).toBeVisible();
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  // Before the values are opened: no round, no payout words, no note - and none was ever shown.
  await expect(page.getByTestId("received-note")).toHaveCount(0);
  await expect(page.getByTestId("decrypted-last-payout")).toHaveCount(0);
  // The two lines exist only on Join: never shown anywhere so far. The row words are checked in the Join section
  // (the home page "Open a real payout" demo has its own "Received in Round 6").
  const before = await everShown(page);
  for (const w of [RECEIVED_SOLD_EARLIER, "You kept your claim"]) expect(before).not.toContain(w);
  const joinText = await page.locator(JOIN).innerText();
  for (const w of ["No payout yet", "Received in Round", "Received"]) expect(joinText).not.toContain(w);
  await page.getByTestId("decrypt-button").click();
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "open");
  return { errors, chain };
}

const row = (page: Page) => page.getByTestId("decrypted-last-payout").locator("xpath=..");

async function finish(page: Page, errors: string[], chain: MockChain) {
  await checkLayout(page);
  expect(chain.methods).not.toContain("eth_getLogs");
  expect(chain.external, "requests that left the machine").toEqual([]);
  expect(errors, "console errors").toEqual([]);
}

for (const vp of [
  { width: 390, height: 844 },
  { width: 320, height: 700 },
]) {
  test.describe(`${vp.width}px`, () => {
    test.use({ viewport: vp });

    test("received > $0: 'Received in Round 5' $1,200, no extra line", async ({ page }) => {
      const { errors, chain } = await open(page, { paid: true, cursors: { "5": FAY_INDEX + 1n }, remaining: "0", payout: "1200000000" });
      await expect(row(page).locator("dt")).toHaveText("Received in Round 5");
      await expect(page.getByTestId("decrypted-last-payout")).toHaveText("$1,200");
      await expect(page.getByTestId("received-note")).toHaveCount(0);
      await finish(page, errors, chain);
    });

    test("claim left $0 + received $0: sold in an earlier round", async ({ page }) => {
      // Settled in Rounds 4 and 5 (sold in 4, an encrypted $0 in 5); Round 6 open.
      const { errors, chain } = await open(page, { paid: true, cursors: { "4": 6n, "5": 6n }, remaining: "0", payout: "0" });
      await expect(row(page).locator("dt")).toHaveText("Received in Round 5");
      await expect(page.getByTestId("decrypted-last-payout")).toHaveText("$0");
      await expect(page.getByTestId("received-note")).toHaveText(RECEIVED_SOLD_EARLIER);
      expect(await everShown(page)).not.toContain("nothing paid");
      await finish(page, errors, chain);
    });

    test("claim left > $0 + received $0: kept the claim in Round 6 (the payout round)", async ({ page }) => {
      // Round 6 is the payout round: settled for fay in Round 6 (no newer round open yet).
      const { errors, chain } = await open(page, { paid: true, cursors: { "6": 6n }, remaining: "15000000", payout: "0", live: { id: 6n, state: 4 } });
      await expect(row(page).locator("dt")).toHaveText("Received in Round 6");
      await expect(page.getByTestId("decrypted-last-payout")).toHaveText("$0");
      await expect(page.getByTestId("received-note")).toHaveText("You kept your claim in Round 6.");
      await finish(page, errors, chain);
    });

    test("newer round open: Round 6 Open, received in Round 5 $0, claim left > $0 -> kept in Round 5", async ({ page }) => {
      const { errors, chain } = await open(page, { paid: true, cursors: { "5": 6n }, remaining: "15000000", payout: "0", live: { id: 6n, state: 1 } });
      await expect(row(page).locator("dt")).toHaveText("Received in Round 5");
      await expect(page.getByTestId("decrypted-last-payout")).toHaveText("$0");
      await expect(page.getByTestId("received-note")).toHaveText("You kept your claim in Round 5.");
      expect(await page.locator(JOIN).innerText()).not.toMatch(/this round|kept your claim in Round 6/);
      await finish(page, errors, chain);
    });

    test("no payout yet: zero handle -> 'No payout yet', no round number, no line", async ({ page }) => {
      const { errors, chain } = await open(page, { paid: false, cursors: {}, remaining: "15000000", payout: "0" });
      await expect(row(page).locator("dt")).toHaveText("Received");
      await expect(page.getByTestId("decrypted-last-payout")).toHaveText("No payout yet");
      await expect(page.getByTestId("received-note")).toHaveCount(0);
      expect(await page.locator(JOIN).innerText()).not.toMatch(/Received in Round/);
      await finish(page, errors, chain);
    });

    test("no payout yet: settled rounds never reached this wallet's index", async ({ page }) => {
      // Rounds 1-2 settled 5 people (before fay joined at index 5); nothing since.
      const { errors, chain } = await open(page, { paid: true, cursors: { "1": FAY_INDEX, "2": FAY_INDEX }, remaining: "15000000", payout: "0" });
      await expect(row(page).locator("dt")).toHaveText("Received");
      await expect(page.getByTestId("decrypted-last-payout")).toHaveText("No payout yet");
      await expect(page.getByTestId("received-note")).toHaveCount(0);
      await finish(page, errors, chain);
    });

    test("the line goes away when the capsule is sealed again", async ({ page }) => {
      const { errors, chain } = await open(page, { paid: true, cursors: { "5": 6n }, remaining: "15000000", payout: "0" });
      await expect(page.getByTestId("received-note")).toHaveText("You kept your claim in Round 5.");
      await page.getByTestId("reseal-button").click();
      await expect(page.getByTestId("received-note")).toHaveCount(0);
      await expect(page.getByTestId("decrypted-last-payout")).toHaveCount(0);
      await finish(page, errors, chain);
    });
  });
}
