// Join: helper copy under the "Encrypting in this browser… N s" timer. Offline (MockChain + FHE stand-in held open),
// with an installed page clock so the elapsed time can be moved past 60 s without waiting.
import { expect, test } from "@playwright/test";
import { connect, FAY, JOIN_TEST_NOW, waitForRound, watchConsole } from "./helpers";
import { fw, installMockWallet, joinTestChain } from "./mocks";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");

const HELP = "This can take up to a minute on a phone. Keep this page open.";
const SLOW = "Still working. Your price has not been sent.";

for (const [w, h] of [
  [390, 844],
  [1280, 800],
])
  test(`encrypt helper: phone line before 60 s, 'Still working' from 60 s, no progress bar @ ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const errors = watchConsole(page);
    const chain = joinTestChain();
    await chain.attach(page);
    await installMockWallet(page, { address: FAY });
    // Fake Date + timers (the round deadline is JOIN_TEST_NOW + 1 day); they run in real time until fast-forwarded.
    await page.clock.install({ time: JOIN_TEST_NOW });
    await page.goto("/#join");
    await waitForRound(page);
    await connect(page);
    await expect(page.getByRole("heading", { name: /You have a spot in Round/ })).toBeVisible();
    await page.getByTestId("choose-button").click();
    await page.getByTestId("bucket-option-3").check();
    await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
    await expect(page.getByTestId("encrypt-help")).toHaveCount(0); // only while encrypting

    await fw.hold(page, "encrypt");
    await page.getByTestId("encrypt-button").click();
    const status = page.getByTestId("encrypt-status");
    const help = page.getByTestId("encrypt-help");
    await expect(status).toHaveAttribute("data-state", "running");
    await expect(status).toHaveText(/^Encrypting in this browser… \d+ s$/);
    await expect(help).toHaveText(HELP);
    await expect(help).toBeVisible();
    await expect(page.getByText(SLOW)).toHaveCount(0);
    await expect(page.locator("progress, [role=progressbar]")).toHaveCount(0);

    // 59 s in: still the first line.
    await page.clock.fastForward(55_000);
    await expect(status).toHaveText(/^Encrypting in this browser… 5\d s$/);
    await expect(help).toHaveText(HELP);
    await expect(page.getByText(SLOW)).toHaveCount(0);

    // 60 s and later: "Still working."
    await page.clock.fastForward(6_000);
    await expect(status).toHaveText(/^Encrypting in this browser… (6\d) s$/);
    await expect(help).toHaveText(SLOW);
    await expect(help).toBeVisible();
    await expect(help).toHaveAttribute("data-slow", "true");
    // Under the timer.
    const sb = (await status.boundingBox())!, hb = (await help.boundingBox())!;
    expect(hb.y).toBeGreaterThanOrEqual(sb.y + sb.height - 1);
    expect(await fw.encrypts(page)).toBe(1);
    expect(chain.txs.length, "nothing sent").toBe(0);

    // When encryption finishes the helper goes away.
    await fw.open(page, "encrypt");
    await expect(status).toHaveAttribute("data-state", "done");
    await expect(page.getByTestId("encrypt-help")).toHaveCount(0);
    expect(chain.external, "requests that left the machine").toEqual([]);
    expect(errors, "console errors").toEqual([]);
  });
