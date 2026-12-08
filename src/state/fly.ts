// Motion for files going somewhere: their pictures fly along an arc into where they went (the shelf,
// the Recycle Bin, a folder, the other pane) and the target gives a small bump. The movement runs on
// the compositor through the Web Animations API, with no per-frame script, and is skipped when
// animations are reduced or the setting is off.
import { settings } from "./settings";

/** Pictures flown at most, so a huge selection costs no more than a small one. */
export const MAX_FLYING = 8;
const FLY_MS = 460;
const STAGGER_MS = 35;
const CARD_PX = 40;

const motionOff = () => typeof document === "undefined" || typeof Element === "undefined" || document.documentElement.classList.contains("reduce-motion") || !settings.transferMotion();

export type Target = Element | DOMRect | { x: number; y: number } | null;

/** The point a flight ends at: the middle of an element or rectangle, or a point. */
export function centerOf(t: Exclude<Target, null>): { x: number; y: number } {
  const r = "getBoundingClientRect" in t ? t.getBoundingClientRect() : t;
  if (!("width" in r)) return r;
  const b = r as DOMRect;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Targets that take files in through their top, like dropping them into a box: the shelf, the bin, the footer actions. */
const TOP_ENTRY = "[data-shelf-toggle], .shelf, .bin-btn, .foot-btn";
export const entersFromTop = (el: Element | null | undefined): boolean => !!el?.closest?.(TOP_ENTRY);

const place = (x: number, y: number, s: number, r: number) => `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${r}deg) scale(${s})`;

/**
 * Keyframes for a flight that ends straight down into (x1, y1): over to a point right above the
 * target, then a vertical drop through its top edge (`topY`), shrinking and fading as it goes in.
 */
export function dropFrames(x0: number, y0: number, x1: number, y1: number, startScale = 1, topY = y1): Keyframe[] {
  const aboveY = Math.min(y0 - 30, topY - 70);
  const tilt = x1 >= x0 ? 6 : -6;
  return [
    { transform: place(x0, y0, startScale, 0), opacity: 1, offset: 0, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" },
    { transform: place(x1, aboveY, startScale * 0.75, tilt), opacity: 1, offset: 0.55, easing: "cubic-bezier(0.55, 0, 0.9, 0.5)" },
    { transform: place(x1, topY, 0.45, 0), opacity: 1, offset: 0.85 },
    { transform: place(x1, y1, 0.2, 0), opacity: 0, offset: 1 },
  ];
}

/** Keyframes for a flight from (x0, y0) to (x1, y1), rising in an arc and shrinking into the target. */
export function arcFrames(x0: number, y0: number, x1: number, y1: number, startScale = 1): Keyframe[] {
  const lift = Math.min(120, 30 + Math.hypot(x1 - x0, y1 - y0) * 0.18);
  const mx = (x0 + x1) / 2;
  const my = Math.min(y0, y1) - lift;
  const at = (x: number, y: number, s: number, r: number) => `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) rotate(${r}deg) scale(${s})`;
  return [
    { transform: at(x0, y0, startScale, 0), opacity: 1, offset: 0 },
    { transform: at(mx, my, startScale * 0.85, x1 >= x0 ? 8 : -8), opacity: 1, offset: 0.5, easing: "cubic-bezier(0.4, 0, 0.9, 0.6)" },
    { transform: at(x1, y1, 0.2, 0), opacity: 0, offset: 1 },
  ];
}

let layer: HTMLDivElement | null = null;
function flightLayer(): HTMLDivElement {
  if (!layer || !layer.isConnected) {
    layer = document.createElement("div");
    layer.className = "fly-layer";
    layer.setAttribute("aria-hidden", "true");
    document.body.appendChild(layer);
  }
  return layer;
}

/** Gives the element files landed in a short bump. */
export function bump(el: Element | null) {
  if (!el || motionOff()) return;
  el.animate([{ transform: "scale(1)" }, { transform: "scale(1.18)" }, { transform: "scale(1)" }], { duration: 320, easing: "cubic-bezier(0.3, 1.6, 0.5, 1)", delay: FLY_MS - 120 });
}

/** The picture inside a row or tile (its thumbnail or icon), else the element itself. */
export function pictureOf(el: Element): Element {
  return el.querySelector(".cell.name img, .cell.name svg, img, svg") ?? el;
}

/** Flies the active pane's selection into a target found once the page has caught up (a shelf that opens, say). */
export function flySelectionTo(target: () => Target, fromTop?: boolean) {
  const sources = selectedItems();
  if (sources.length === 0) return;
  requestAnimationFrame(() => flyInto(sources, target(), fromTop));
}

/** Flies copies of `sources` (their pictures) into `target`; `fromTop` drops them in from straight above (box-like targets do anyway). */
export function flyInto(sources: readonly Element[], target: Target, fromTop?: boolean) {
  if (!target || motionOff() || sources.length === 0) return;
  const end = centerOf(target);
  const el = "getBoundingClientRect" in target ? target : null;
  const topEntry = fromTop ?? entersFromTop(el);
  const topEdge = el ? el.getBoundingClientRect().top + 4 : end.y;
  const host = flightLayer();
  const visible = sources.filter((s) => {
    const r = s.getBoundingClientRect();
    return r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  });
  visible.slice(0, MAX_FLYING).forEach((src, i) => {
    const pic = pictureOf(src);
    const r = pic.getBoundingClientRect();
    const card = document.createElement("div");
    card.className = "fly-card";
    card.appendChild(pic.cloneNode(true));
    host.appendChild(card);
    const scale = Math.max(0.5, Math.min(1.6, Math.max(r.width, r.height) / CARD_PX));
    const half = CARD_PX / 2;
    const [x0, y0, x1, y1] = [r.x + r.width / 2 - half, r.y + r.height / 2 - half, end.x - half, end.y - half];
    const frames = topEntry ? dropFrames(x0, y0, x1, y1, scale, topEdge - half) : arcFrames(x0, y0, x1, y1, scale);
    const anim = card.animate(frames, {
      duration: topEntry ? FLY_MS + 120 : FLY_MS,
      delay: i * STAGGER_MS,
      easing: "linear",
      fill: "both",
    });
    anim.onfinish = anim.oncancel = () => card.remove();
  });
  bump("getBoundingClientRect" in target ? target : null);
}

/** Shrinks `sources` away where they are (a permanent delete has nowhere to go). */
export function vanish(sources: readonly Element[]) {
  if (motionOff()) return;
  sources.slice(0, MAX_FLYING * 4).forEach((src, i) => {
    pictureOf(src).animate([{ transform: "scale(1)", opacity: 1 }, { transform: "scale(0.2) rotate(-10deg)", opacity: 0 }], {
      duration: 260,
      delay: i * 15,
      easing: "cubic-bezier(0.5, 0, 0.75, 0)",
      fill: "forwards",
    });
  });
}

/** The selected rows and tiles of the active pane, in screen order. */
export function selectedItems(): Element[] {
  return motionOff() ? [] : [...document.querySelectorAll(".pane.active [data-item].selected")];
}

/** Where things fly to, as they are on screen right now. */
const find = (sel: string): Element | null => (typeof document === "undefined" ? null : document.querySelector(sel));
export const targets = {
  shelf: (): Element | null => find(".shelf") ?? find("[data-shelf-toggle]"),
  bin: (): Element | null => find(".bin-btn"),
  /** The top of the other pane's file list, where the files settle in. */
  otherPane: (): Target => {
    const pane = find(".pane:not(.active)");
    const list = pane?.querySelector(".filelist-body, [class$='-view']") ?? pane;
    if (!list) return null;
    const r = list.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + Math.min(90, r.height / 3) };
  },
};

/** Drop targets a flight lands on; anything bigger than a button lands where the pointer let go. */
const LANDING = "[data-shelf-toggle], .bin-btn, .foot-btn, .tab, .row, .bento-item, [class*='tile'], [class*='side'] li, [class*='side-item'], .crumb, button";
const MAX_LANDING_PX = 220;

/** Where a drop at (x, y) on `hit` should land: the button or item it went into, or the pointer. */
export function landingFor(hit: Element | null, x: number, y: number, fromPane?: Element | null): { at: Target; bumpEl: Element | null; fromTop: boolean } {
  const landing = landingIn(hit, x, y);
  // Files going over to the other split pane drop into it from above, like into the shelf or the bin.
  const pane = hit?.closest(".pane");
  if (fromPane && pane && pane !== fromPane) landing.fromTop = true;
  return landing;
}

function landingIn(hit: Element | null, x: number, y: number): { at: Target; bumpEl: Element | null; fromTop: boolean } {
  const el = hit?.closest(LANDING) ?? null;
  if (!el) return { at: { x, y }, bumpEl: null, fromTop: false };
  // The shelf panel is big, so files drop into it where the pointer is, but still from the top.
  if (entersFromTop(el) && el.getBoundingClientRect().width > MAX_LANDING_PX) return { at: { x, y }, bumpEl: null, fromTop: true };
  const pic = el.classList.contains("row") || el.classList.contains("bento-item") ? pictureOf(el) : el;
  const r = pic.getBoundingClientRect();
  if (r.width > MAX_LANDING_PX || r.height > MAX_LANDING_PX) return { at: { x, y }, bumpEl: null, fromTop: false };
  return { at: r, bumpEl: pic, fromTop: entersFromTop(el) };
}
