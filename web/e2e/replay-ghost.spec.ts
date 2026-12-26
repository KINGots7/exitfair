// Replay on a phone: no ghost copy of the name labels while the 3D scene loads and after it has loaded
// (iPhone / MetaMask browser bug: labels were moved while .scene was still "flat" and iOS left them painted over
// "Step 1 of 5"). A sampler installed before the page loads records every animation frame (and every DOM change)
// from the static view, through the 3D load (slowed down here), to well after it. Offline (MockChain).
import { expect, test, type Page } from "@playwright/test";
import { watchConsole } from "./helpers";
import { MockChain } from "./mocks";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");

const NAMES = ["Ava", "Ben", "Cole", "Drew", "Emma"];

type Sample = {
  t: number;
  why: string;
  scene: string;
  flat: boolean;
  counts: Record<string, number>;
  outside: string[];
  movedWhileFlat: number;
  overStep: string[];
};

async function installSampler(page: Page) {
  await page.addInitScript((names: string[]) => {
    const samples: unknown[] = [];
    const w = window as unknown as { __ghost: { samples: unknown[]; stop: boolean } };
    w.__ghost = { samples, stop: false };
    const visible = (el: Element) => {
      if (el.getClientRects().length === 0) return false;
      const s = getComputedStyle(el);
      return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0;
    };
    const inside = (a: DOMRect, b: DOMRect) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
    const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const sample = (why: string) => {
      const hero = document.querySelector('[data-testid="replay-view"] .hero');
      const scene = document.querySelector<HTMLElement>('[data-testid="replay-scene"]');
      if (!hero || !scene) return;
      const counts: Record<string, number> = Object.fromEntries(names.map((n) => [n, 0]));
      const walker = document.createTreeWalker(hero, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        if (!el || !visible(el)) continue;
        for (const name of names) if (new RegExp(`\\b${name}\\b`).test(n.textContent ?? "")) counts[name]++;
      }
      const sb = scene.getBoundingClientRect();
      const step = document.querySelector('[data-testid="replay-stepn"]')?.getBoundingClientRect();
      const flat = scene.classList.contains("flat");
      const outside: string[] = [];
      const overStep: string[] = [];
      let movedWhileFlat = 0;
      scene.querySelectorAll<HTMLElement>(".pod").forEach((pod) => {
        const b = pod.getBoundingClientRect();
        const label = pod.childNodes[0]?.textContent ?? "?";
        if (!inside(b, sb)) outside.push(`${label} ${b.left.toFixed(1)},${b.top.toFixed(1)},${b.right.toFixed(1)},${b.bottom.toFixed(1)} vs scene ${sb.left.toFixed(1)},${sb.top.toFixed(1)},${sb.right.toFixed(1)},${sb.bottom.toFixed(1)}`);
        if (step && overlap(b, step)) overStep.push(label);
        if (flat && (pod.style.transform || getComputedStyle(pod).transform !== "none")) movedWhileFlat++;
      });
      samples.push({ t: performance.now(), why, scene: scene.dataset.scene ?? "", flat, counts, outside, movedWhileFlat, overStep });
    };
    const frame = () => {
      if (w.__ghost.stop) return;
      sample("frame");
      requestAnimationFrame(frame);
    };
    // From the moment the server HTML is parsed (the static view, long before the 3D module arrives).
    const begin = () => {
      requestAnimationFrame(frame);
      new MutationObserver(() => {
        if (!w.__ghost.stop) sample("mutation");
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "data-scene"], characterData: true });
      sample("parsed");
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", begin, { once: true });
    else begin();
  }, NAMES);
}

/** Holds the JS chunk that contains three.js (the 3D scene module) for `ms`, so the static view is sampled for a while. */
async function slowSceneModule(page: Page, ms: number) {
  let held = 0;
  await page.route(/\/_next\/static\/chunks\/.*\.js(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    const body = await res.body();
    if (body.includes("WebGLRenderer")) {
      held++;
      await new Promise((r) => setTimeout(r, ms));
    }
    await route.fulfill({ response: res, body });
  });
  return () => held;
}

for (const [w, h] of [
  [390, 844],
  [320, 700],
])
  test(`replay: each name shown exactly once and inside the scene at every frame, before and after 3D loads @ ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const errors = watchConsole(page);
    const chain = new MockChain();
    chain.history = true;
    await chain.attach(page);
    await installSampler(page);
    const held = await slowSceneModule(page, 2_500);
    await page.goto("/");
    const scene = page.getByTestId("replay-scene");
    await expect(page.getByTestId("replay-stepn")).toHaveText("Step 1 of 5");
    await expect(scene).toHaveAttribute("data-scene", "3d", { timeout: 60_000 });
    await page.waitForTimeout(3_000); // keep sampling well after the 3D scene has loaded
    const samples = await page.evaluate(() => {
      const g = (window as unknown as { __ghost: { samples: unknown[]; stop: boolean } }).__ghost;
      g.stop = true;
      return g.samples;
    }) as Sample[];

    expect(held(), "the 3D module load was slowed down").toBeGreaterThan(0);
    const before = samples.filter((s) => s.scene !== "3d");
    const after = samples.filter((s) => s.scene === "3d");
    // Software WebGL (swiftshader) draws few frames a second, so the windows are checked by time and frame count.
    const span = (xs: Sample[]) => (xs.length ? xs[xs.length - 1].t - xs[0].t : 0);
    expect(before.filter((s) => s.why === "frame").length, "frames sampled while the 3D scene loads").toBeGreaterThan(20);
    expect(span(before), "ms sampled while the 3D scene loads").toBeGreaterThan(2_000);
    expect(after.filter((s) => s.why === "frame").length, "frames sampled after the 3D scene loaded").toBeGreaterThanOrEqual(5);
    expect(span(after), "ms sampled after the 3D scene loaded").toBeGreaterThan(2_500);

    const bad: string[] = [];
    for (const s of samples) {
      const where = `${s.why} @${s.t.toFixed(0)}ms scene=${s.scene}${s.flat ? " flat" : ""}`;
      for (const n of NAMES) if (s.counts[n] !== 1) bad.push(`${where}: "${n}" shown ${s.counts[n]} times`);
      for (const o of s.outside) bad.push(`${where}: outside the scene: ${o}`);
      if (s.movedWhileFlat) bad.push(`${where}: ${s.movedWhileFlat} pods have a transform while the scene is flat`);
      if (s.overStep.length) bad.push(`${where}: over "Step 1 of 5": ${s.overStep.join(", ")}`);
    }
    expect(bad.slice(0, 20), `${bad.length} bad samples of ${samples.length}`).toEqual([]);

    // 3D mode still works: pods are absolutely positioned and moved to their capsules (all at different places).
    const pods = await scene.locator(".pod").evaluateAll((els) =>
      els.map((e) => ({ pos: getComputedStyle(e).position, tf: (e as HTMLElement).style.transform, box: e.getBoundingClientRect().toJSON() as DOMRect })),
    );
    expect(pods).toHaveLength(5);
    for (const p of pods) {
      expect(p.pos).toBe("absolute");
      expect(p.tf).toMatch(/^translate\(-?[\d.]+px, ?-?[\d.]+px\)$/);
    }
    expect(new Set(pods.map((p) => Math.round(p.box.x))).size, "pods at different places").toBe(5);
    // Every pod can still be picked in 3D mode.
    await page.getByTestId("replay-person-cole").click();
    await expect(page.getByTestId("replay-private-title")).toHaveText("What only Cole sees");
    expect(chain.external, "requests that left the machine").toEqual([]);
    expect(errors, "console errors").toEqual([]);
  });
