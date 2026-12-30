import { describe, expect, it } from "vitest";
import { fullyVisible, SCROLL_GAP, scrollTargetY } from "@/lib/scroll";

const v = { scrollY: 1000, height: 844, offset: 0 };

describe("auto-scroll target", () => {
  it("a fully visible target never scrolls", () => {
    expect(fullyVisible({ top: 0, bottom: 844 }, v)).toBe(true);
    expect(scrollTargetY({ top: 100, bottom: 140 }, v, "top")).toBeNull();
    expect(scrollTargetY({ top: 100, bottom: 140 }, v, "nearest")).toBeNull();
  });

  it("top: the target's top goes to the top of the screen, with a small gap", () => {
    expect(scrollTargetY({ top: 900, bottom: 940 }, v, "top")).toBe(1000 + 900 - SCROLL_GAP);
    expect(scrollTargetY({ top: -300, bottom: -260 }, v, "top")).toBe(1000 - 300 - SCROLL_GAP);
  });

  it("top: never above the page's top", () => {
    expect(scrollTargetY({ top: -995, bottom: -950 }, { ...v, scrollY: 5 }, "top")).toBe(0);
  });

  it("a fixed header is not counted as visible space", () => {
    const h = { ...v, offset: 64 };
    expect(fullyVisible({ top: 40, bottom: 80 }, h)).toBe(false);
    expect(scrollTargetY({ top: 40, bottom: 80 }, h, "top")).toBe(1000 + 40 - 64 - SCROLL_GAP);
  });

  it("nearest: below the screen, the least movement that shows all of it", () => {
    expect(scrollTargetY({ top: 800, bottom: 900 }, v, "nearest")).toBe(1000 + 900 - 844 + SCROLL_GAP);
  });

  it("nearest: above the screen, or taller than it, its top goes to the top", () => {
    expect(scrollTargetY({ top: -200, bottom: -100 }, v, "nearest")).toBe(1000 - 200 - SCROLL_GAP);
    expect(scrollTargetY({ top: 500, bottom: 2000 }, v, "nearest")).toBe(1000 + 500 - SCROLL_GAP);
  });
});
