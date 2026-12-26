// Live round capsule layout: balanced rows (7 = 4 + 3), nobody hidden behind another capsule, no capsule over a
// price label or any text, everything inside the screen with a margin; re-arranged when the phone turns.
// Offline and deterministic: MockChain (e2e/mocks.ts) serves the round and N participants. Measured only after the
// capsules have landed (data-settled="true"). 3D: boxes from the scene's own projection (__scene.boxes); no WebGL:
// the static rows (.mini ul / li) are measured instead.
import { expect, test, type Page } from "@playwright/test";
import { randomAddress, watchConsole } from "./helpers";
import { MockChain } from "./mocks";

type Box = { x: number; y: number; w: number; h: number };
type Measured = { status: string; rows: string; caps: (Box & { row: number })[]; labels: (Box & { text: string })[]; texts: (Box & { text: string })[]; host: Box; vw: number; vh: number };

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
/** Expected rows, back row first. */
const EXPECTED: Record<"phone" | "desktop", Record<number, number[]>> = {
  phone: { 5: [3, 2], 6: [3, 3], 7: [4, 3], 8: [4, 4], 12: [4, 4, 4] },
  desktop: { 5: [3, 2], 6: [3, 3], 7: [4, 3], 8: [4, 4], 12: [6, 6] },
};
const EDGE = 8; // px from every screen edge

async function open(page: Page, n: number) {
  const errors = watchConsole(page);
  const chain = new MockChain();
  chain.live = { id: 9n, state: 1 };
  chain.participants = Array.from({ length: n }, () => randomAddress());
  await chain.attach(page);
  await page.goto("/#round");
  await expect(page.getByTestId("live-count")).toHaveText(String(n), { timeout: 30_000 });
  return { errors, chain };
}

async function settle(page: Page) {
  const scene = page.getByTestId("live-scene");
  await expect(scene).toHaveAttribute("data-scene", /3d|fallback/, { timeout: 30_000 });
  await scene.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(scene).toHaveAttribute("data-settled", "true", { timeout: 30_000 });
}

function measure(page: Page): Promise<Measured> {
  return page.evaluate(() => {
    type B = { x: number; y: number; w: number; h: number };
    const rect = (r: DOMRect): B => ({ x: r.left, y: r.top, w: r.width, h: r.height });
    const host = document.querySelector('[data-testid="live-scene"]') as HTMLElement & {
      __scene?: { boxes(k: string): { capsules: (B & { row: number })[]; labels: (B & { text: string })[] } };
    };
    const status = host.dataset.scene ?? "";
    let caps: (B & { row: number })[] = [];
    let labels: (B & { text: string })[] = [];
    if (status === "3d" && host.__scene) {
      const c = host.querySelector("canvas")!.getBoundingClientRect();
      const b = host.__scene.boxes("round");
      caps = b.capsules.map((q) => ({ ...q, x: q.x + c.left, y: q.y + c.top }));
      labels = b.labels.map((q) => ({ ...q, x: q.x + c.left, y: q.y + c.top }));
    } else {
      caps = [...host.querySelectorAll(".mini ul")].flatMap((ul, row) => [...ul.querySelectorAll("li")].map((li) => ({ ...rect(li.getBoundingClientRect()), row })));
    }
    // Every piece of text on the round screen around the scene.
    const texts = [...document.querySelectorAll<HTMLElement>('[data-testid="live-round"] :is(h1, h2, p, span, .clock, button)')]
      .filter((el) => !host.contains(el) && el.offsetParent !== null && (el.textContent ?? "").trim())
      .map((el) => ({ ...rect(el.getBoundingClientRect()), text: el.textContent!.trim().slice(0, 30) }));
    return { status, rows: host.dataset.rows ?? "", caps, labels, texts, host: rect(host.getBoundingClientRect()), vw: document.documentElement.clientWidth, vh: innerHeight };
  });
}

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function checkLayout(m: Measured, rows: number[]) {
  expect(m.rows, "data-rows").toBe(rows.join(","));
  expect(m.caps, "capsules drawn").toHaveLength(rows.reduce((a, b) => a + b, 0));
  // Row arrangement: the right number of capsules per row, each row on one line, rows one behind the other.
  const byRow = rows.map((_, r) => m.caps.filter((c) => c.row === r));
  expect(byRow.map((r) => r.length), "capsules per row").toEqual(rows);
  for (const [r, caps] of byRow.entries()) {
    const ys = caps.map((c) => c.y + c.h / 2);
    const h = caps.reduce((a, c) => a + c.h, 0) / caps.length;
    // Same line up to the capsules' gentle idle bob (well under a fifth of a capsule).
    expect(Math.max(...ys) - Math.min(...ys), `row ${r} on one line`).toBeLessThan(Math.max(3, 0.2 * h));
    if (r > 0) {
      const backBottom = Math.max(...byRow[r - 1].map((c) => c.y + c.h));
      const frontTop = Math.min(...caps.map((c) => c.y));
      expect(frontTop, `row ${r} drawn below row ${r - 1} (nobody hidden behind)`).toBeGreaterThanOrEqual(backBottom);
    }
  }
  // No capsule touches another, a price label, or any text.
  for (let i = 0; i < m.caps.length; i++)
    for (let j = i + 1; j < m.caps.length; j++) expect(overlap(m.caps[i], m.caps[j]), `capsule ${i} overlaps capsule ${j}`).toBe(false);
  for (const [i, c] of m.caps.entries()) {
    for (const l of m.labels) expect(overlap(c, l), `capsule ${i} covers price label ${l.text}`).toBe(false);
    for (const t of m.texts) expect(overlap(c, t), `capsule ${i} covers text "${t.text}"`).toBe(false);
    // Inside the screen with a margin, and inside the scene box.
    expect(c.x, `capsule ${i} left edge`).toBeGreaterThanOrEqual(EDGE);
    expect(c.x + c.w, `capsule ${i} right edge`).toBeLessThanOrEqual(m.vw - EDGE);
    expect(c.y, `capsule ${i} top edge`).toBeGreaterThanOrEqual(EDGE);
    expect(c.y + c.h, `capsule ${i} bottom edge`).toBeLessThanOrEqual(m.vh - EDGE);
    expect(c.x, `capsule ${i} inside the scene (left)`).toBeGreaterThanOrEqual(m.host.x);
    expect(c.x + c.w, `capsule ${i} inside the scene (right)`).toBeLessThanOrEqual(m.host.x + m.host.w);
    expect(c.y, `capsule ${i} inside the scene (top)`).toBeGreaterThanOrEqual(m.host.y);
    expect(c.y + c.h, `capsule ${i} inside the scene (bottom)`).toBeLessThanOrEqual(m.host.y + m.host.h);
  }
  // The price labels themselves are not clipped either (3D only).
  if (m.status === "3d") {
    expect(m.labels).toHaveLength(8);
    for (const l of m.labels) {
      expect(l.x, `label ${l.text} left`).toBeGreaterThanOrEqual(m.host.x);
      expect(l.x + l.w, `label ${l.text} right`).toBeLessThanOrEqual(m.host.x + m.host.w);
      expect(l.y, `label ${l.text} top`).toBeGreaterThanOrEqual(m.host.y);
    }
  }
}

for (const [name, vp] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const)
  for (const n of [5, 6, 7, 8, 12])
    test(`balanced rows, no overlap, inside the screen: ${n} people @ ${name} ${vp.width}x${vp.height}`, async ({ page }) => {
      await page.setViewportSize(vp);
      const { errors, chain } = await open(page, n);
      await settle(page);
      const m = await measure(page);
      checkLayout(m, EXPECTED[name][n]);
      expect(chain.external).toEqual([]);
      expect(errors).toEqual([]);
    });

test("rotating the phone (390x844 -> 844x390) re-arranges the capsules and the layout stays valid", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const { errors, chain } = await open(page, 12);
  await settle(page);
  const before = await measure(page);
  checkLayout(before, [4, 4, 4]);
  await page.setViewportSize({ width: PHONE.height, height: PHONE.width });
  const scene = page.getByTestId("live-scene");
  await expect(scene).toHaveAttribute("data-rows", "6,6", { timeout: 10_000 }); // wide rule after turning
  await settle(page);
  await page.waitForTimeout(300); // one more frame after the resize
  const after = await measure(page);
  checkLayout(after, [6, 6]);
  expect(after.host.w).toBeGreaterThan(before.host.w);
  // And back: the phone rows return.
  await page.setViewportSize(PHONE);
  await expect(scene).toHaveAttribute("data-rows", "4,4,4", { timeout: 10_000 });
  await settle(page);
  await page.waitForTimeout(300);
  checkLayout(await measure(page), [4, 4, 4]);
  expect(chain.external).toEqual([]);
  expect(errors).toEqual([]);
});

test("rotating with the same rows (7 = 4 + 3) refits the layout to the new shape", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const { errors } = await open(page, 7);
  await settle(page);
  checkLayout(await measure(page), [4, 3]);
  await page.setViewportSize({ width: PHONE.height, height: PHONE.width });
  await settle(page);
  await page.waitForTimeout(300);
  checkLayout(await measure(page), [4, 3]);
  expect(errors).toEqual([]);
});
