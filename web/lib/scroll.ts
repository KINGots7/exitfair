// Auto-scroll helpers. The page never scrolls by itself except for these cases (see components/App.tsx,
// FundPanel.tsx and JoinPanel.tsx):
//   - a page change from a link goes to the top, instantly (Back / Forward keep the browser's own position);
//   - inside a page, a new step brings its heading to the top of the screen (smooth; instant with reduced motion);
//   - a result, error or status message that is off screen is brought into view.
// Nothing scrolls when the target is already fully visible.

/** Gap kept between the top of the screen (or a fixed header) and the target, in CSS px. */
export const SCROLL_GAP = 12;

export type Box = { top: number; bottom: number };
export type Viewport = { scrollY: number; height: number; /** height covered by fixed / sticky bars at the top */ offset: number };

/** Fully visible = not under a fixed header and not below the bottom of the screen. */
export function fullyVisible(b: Box, v: Pick<Viewport, "height" | "offset">): boolean {
  return b.top >= v.offset && b.bottom <= v.height;
}

/**
 * Document scroll position (px) that shows `b` (a box in viewport coordinates), or null if it's fully visible.
 * "top": the box's top goes to the top of the screen, below any fixed header.
 * "nearest": the least movement that shows the whole box (its top if it is taller than the screen).
 */
export function scrollTargetY(b: Box, v: Viewport, align: "top" | "nearest"): number | null {
  if (fullyVisible(b, v)) return null;
  const toTop = v.scrollY + b.top - v.offset - SCROLL_GAP;
  if (align === "top" || b.top < v.offset) return Math.max(0, toTop);
  const fits = b.bottom - b.top <= v.height - v.offset - 2 * SCROLL_GAP;
  return Math.max(0, fits ? v.scrollY + b.bottom - v.height + SCROLL_GAP : toTop);
}

export const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Height of fixed / sticky bars pinned to the top of the screen (the site header, if it is ever made sticky). */
export function topOffset(): number {
  let off = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("body > header, [data-fixed-top]"))) {
    const cs = getComputedStyle(el);
    if (cs.position !== "fixed" && cs.position !== "sticky") continue;
    const r = el.getBoundingClientRect();
    if (r.top <= 1 && r.bottom > 0) off = Math.max(off, r.bottom);
  }
  return off;
}

/** When the last smooth scroll started here (it may still be running for up to SMOOTH_MS). */
let smoothAt = 0;
const SMOOTH_MS = 1500;

const viewport = (): Viewport => ({ scrollY: window.scrollY, height: window.innerHeight, offset: topOffset() });

/** The page's top, instantly (page changes). */
export function scrollPageTop() {
  if (window.scrollY !== 0) window.scrollTo({ top: 0, left: window.scrollX, behavior: "instant" });
}

/**
 * Brings `el` into view if it isn't fully visible: smooth, or instant with reduced motion. `include` are elements just
 * above it (a status line) that should show too when they fit. Returns true if it scrolled.
 */
export function reveal(el: Element | null | undefined, align: "top" | "nearest", include: (Element | null | undefined)[] = []): boolean {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false; // hidden (display: none)
  const v = viewport();
  let top = r.top;
  for (const x of include) {
    if (!x || !x.isConnected) continue;
    const xr = x.getBoundingClientRect();
    if (xr.height === 0) continue;
    if (xr.top < top && r.bottom - xr.top <= v.height - v.offset - 2 * SCROLL_GAP) top = xr.top;
  }
  const y = scrollTargetY({ top, bottom: r.bottom }, v, align);
  if (y === null || Math.abs(y - window.scrollY) < 1) {
    // A newer target wins: stop a smooth scroll still going to an older one (it could end past this target).
    if (Date.now() - smoothAt < SMOOTH_MS) window.scrollTo({ top: window.scrollY, left: window.scrollX, behavior: "instant" });
    smoothAt = 0;
    return false;
  }
  const smooth = !reducedMotion();
  const from = window.scrollY;
  window.scrollTo({ top: y, left: window.scrollX, behavior: smooth ? "smooth" : "instant" });
  if (smooth) {
    const at = (smoothAt = Date.now());
    // If the smooth scroll never started (the browser dropped it), jump. A user's own scroll moves the page: left alone.
    setTimeout(() => {
      if (smoothAt === at && Math.abs(window.scrollY - from) < 1 && el.isConnected) window.scrollTo({ top: y, left: window.scrollX, behavior: "instant" });
    }, SMOOTH_MS);
  }
  return true;
}

/** A new step: focus its heading (without the browser's own jump) and bring it to the top if it isn't fully visible. */
export function revealStep(heading: HTMLElement | null | undefined, include: (Element | null | undefined)[] = []) {
  if (!heading || !heading.isConnected) return;
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1"); // focusable by script, not by Tab
  // Keep focus where it is if the user is typing in a field of the new step.
  const a = document.activeElement as HTMLElement | null;
  const typing = !!a && a !== document.body && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && !["radio", "checkbox", "button", "submit"].includes((a as HTMLInputElement).type)));
  if (!typing) heading.focus({ preventScroll: true });
  reveal(heading, "top", include);
  // The screen can still change size just after the step change (the old step's content going, a fresh read): check
  // once more when that has settled, unless the user has scrolled themselves since.
  watchUserScroll();
  const t0 = Date.now();
  setTimeout(() => {
    if (userScrollAt >= t0 || !heading.isConnected) return;
    reveal(heading, "top", include);
  }, SMOOTH_MS + 100);
}

/** Last time the user scrolled the page themselves (wheel, touch, keys). */
let userScrollAt = 0;
let watching = false;
function watchUserScroll() {
  if (watching) return;
  watching = true;
  const mark = () => (userScrollAt = Date.now());
  window.addEventListener("wheel", mark, { passive: true });
  window.addEventListener("touchmove", mark, { passive: true });
  window.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) mark();
  });
}

/**
 * User intent for in-page auto-scroll: a step change only scrolls if the user pressed a button or link in the panel
 * recently (or a transaction / long task the user started is running). Background refreshes and the first load don't.
 */
export const INTENT_MS = 10_000;
export function isIntentTarget(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false;
  const el = t.closest("button, a, [role='button']");
  return !!el && !(el as HTMLButtonElement).disabled;
}
