// The drag preview: up to three thumbnails that follow the pointer on springs while files are
// dragged inside the window. It is drawn once per drag; each frame only changes transforms, and the
// animation loop stops whenever the cards are at rest.
import { For, Show } from "solid-js";
import { render } from "solid-js/web";
import { GridThumb } from "../components/Extras";
import { newCard, snap, step, type Card } from "../lib/dragPhysics";
import { cloudState, isDir } from "../lib/listing";
import { dragState, leftWindow, onDragReset } from "./drag";
import { bump, centerOf, dropFrames, landingFor, type Target } from "./fly";
import { settings } from "./settings";
import type { TabModel } from "./tab";

export interface GhostItem {
  readonly path: string;
  readonly modified: number;
  readonly name: string;
  readonly dir: boolean;
  readonly online?: boolean;
}

/** Thumbnails shown at most, however many items are dragged. */
export const MAX_GHOST_CARDS = 3;
const CARD_PX = 64;
/** Where the stack sits relative to the pointer: below and to the right, clear of the cursor. */
const OFFSET_X = 14;
const OFFSET_Y = 16;

interface Ghost {
  root: HTMLDivElement;
  els: HTMLElement[];
  cards: Card[];
  dispose: () => void;
  px: number;
  py: number;
  frame: number;
  last: number;
  shown: boolean;
  /** Where a drop sent the files, so the cards fly in there instead of fading. */
  landing: { at: Target; bumpEl: Element | null; fromTop: boolean } | null;
  /** The drop that set `landing`; the cards only fly in if a drop zone took it. */
  drop: Event | null;
}

let ghost: Ghost | null = null;
/** The split pane the drag started in, so a drop in the other one can drop in from above. */
let sourcePane: Element | null = null;

const reduced = () => document.documentElement.classList.contains("reduce-motion");

/** True when dragging should draw the animated preview instead of Windows' drag picture. */
export const ghostEnabled = () => settings.dragPreview();

function paint(g: Ghost) {
  for (let i = 0; i < g.cards.length; i++) {
    const c = g.cards[i];
    g.els[i].style.transform = `translate3d(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px, 0) rotate(${c.r.toFixed(2)}deg) scale(${c.s.toFixed(3)})`;
  }
}

function tick(now: number) {
  const g = ghost;
  if (!g) return;
  const resting = step(g.cards, g.px, g.py, (now - g.last) / 1000);
  g.last = now;
  paint(g);
  g.frame = resting ? 0 : requestAnimationFrame(tick);
}

function wake(g: Ghost) {
  if (g.frame) return;
  g.last = performance.now();
  g.frame = requestAnimationFrame(tick);
}

let listening = false;
/** Follows the pointer through dragover, and ends with every drag; hooked up on the first preview. */
function listen() {
  if (listening) return;
  listening = true;
  onDragReset(() => endGhost());
  window.addEventListener(
    "dragover",
    (e) => {
      moveGhost(e.clientX, e.clientY);
      // The drop zone under the pointer decides copy or move during this same event; read it once it has.
      setTimeout(() => showEffect(e.defaultPrevented ? (e.dataTransfer?.dropEffect ?? "none") : "none"), 0);
    },
    true,
  );
  // A drop only reaches the page when something took it, so the cards can fly into that.
  window.addEventListener(
    "drop",
    (e) => {
      if (!ghost) return;
      ghost.landing = landingFor(e.target as Element | null, e.clientX, e.clientY, sourcePane);
      ghost.drop = e;
    },
    true,
  );
  // Leaving the window: a native drag carries on outside it, so only the preview hides.
  window.addEventListener("dragleave", (e) => dragState.native && leftWindow(e) && hideGhost());
}

/** Starts the preview for `items` (the first ones are shown) at the pointer. */
export function startGhost(items: readonly GhostItem[], total: number, virtual: boolean, x: number, y: number) {
  endGhost(true);
  if (!ghostEnabled() || items.length === 0) return;
  listen();
  const shown = items.slice(0, MAX_GHOST_CARDS);
  const root = document.createElement("div");
  root.className = "drag-ghost";
  root.setAttribute("aria-hidden", "true");
  document.body.appendChild(root);
  const dispose = render(
    () => (
      // Back cards first, so the front card is painted on top.
      <For each={[...shown].reverse()}>
        {(it, i) => (
          <div class="drag-ghost-card">
            <GridThumb path={it.path} modified={it.modified} virtual={virtual} name={it.name} dir={it.dir} online={it.online} size={CARD_PX} />
            <Show when={i() === shown.length - 1 && total > 1}>
              <span class="drag-ghost-count">{total > 999 ? "999+" : total}</span>
            </Show>
            <Show when={i() === shown.length - 1}>
              <span class="drag-ghost-effect" />
            </Show>
          </div>
        )}
      </For>
    ),
    root,
  );
  const els = [...root.children].reverse() as HTMLElement[];
  const px = x + OFFSET_X;
  const py = y + OFFSET_Y;
  const cards = shown.map(() => newCard(px, py));
  ghost = { root, els, cards, dispose, px, py, frame: 0, last: 0, shown: true, landing: null, drop: null };
  if (reduced()) {
    snap(cards, px, py);
    paint(ghost);
  } else wake(ghost);
}

/** Moves the preview's target to the pointer. */
export function moveGhost(x: number, y: number) {
  const g = ghost;
  if (!g || (x === 0 && y === 0)) return;
  g.px = x + OFFSET_X;
  g.py = y + OFFSET_Y;
  if (!g.shown) {
    g.shown = true;
    g.root.classList.remove("away");
  }
  if (reduced()) {
    snap(g.cards, g.px, g.py);
    paint(g);
  } else wake(g);
}

/** What a drop here would do, shown on the front card: copy (+), move (→) or nothing. */
export function showEffect(effect: string) {
  const g = ghost;
  const shown = effect === "copy" || effect === "move" || effect === "link" ? effect : "none";
  if (!g || g.root.dataset.effect === shown) return;
  g.root.dataset.effect = shown;
}

/** Hides the preview while the pointer is outside the window. */
export function hideGhost() {
  const g = ghost;
  if (!g || !g.shown) return;
  g.shown = false;
  g.root.classList.add("away");
}

/** Ends the preview: it fades out, or goes at once when `now`. */
export function endGhost(now = false) {
  const g = ghost;
  if (!g) return;
  ghost = null;
  if (g.frame) cancelAnimationFrame(g.frame);
  const remove = () => {
    g.dispose();
    g.root.remove();
  };
  if (now || reduced()) return remove();
  // By the time the drag ends, every drop zone has seen the drop: one that took it called preventDefault.
  const taken = !g.drop || g.drop.defaultPrevented;
  if (g.landing?.at && g.shown && taken) return land(g, g.landing, remove);
  g.root.classList.add("leaving");
  setTimeout(remove, 180);
}

/** Flies the cards from where they are into the drop target, then removes them. */
function land(g: Ghost, landing: NonNullable<Ghost["landing"]>, done: () => void) {
  const at = landing.at as Exclude<Target, null>;
  const end = centerOf(at);
  const half = CARD_PX / 2;
  // A box-like target (shelf, bin, footer actions) takes the cards in from straight above.
  const topY = "height" in at ? (at as DOMRect).top + 4 : end.y;
  let left = g.els.length;
  g.els.forEach((el, i) => {
    const c = g.cards[i];
    const frames: Keyframe[] = landing.fromTop
      ? dropFrames(c.x, c.y, end.x - half, end.y - half, c.s, topY - half)
      : [{ transform: "", opacity: 1 }, { transform: `translate3d(${(end.x - half).toFixed(1)}px, ${(end.y - half).toFixed(1)}px, 0) rotate(0deg) scale(0.15)`, opacity: 0 }];
    frames[0].transform = el.style.transform;
    const anim = el.animate(frames, { duration: landing.fromTop ? 420 : 260, delay: i * 40, easing: landing.fromTop ? "linear" : "cubic-bezier(0.55, 0, 0.8, 0.4)", fill: "forwards" });
    anim.onfinish = anim.oncancel = () => --left === 0 && done();
  });
  bump(landing.bumpEl);
}

/**
 * Starts the preview for a drag out of a file view: the item under the pointer in front, then the
 * rest of the selection. Hides the browser's own drag picture, which would otherwise show twice.
 */
export function startTabGhost(e: DragEvent, tab: TabModel, entry: number) {
  if (!ghostEnabled()) return;
  const l = tab.listing();
  // Only the first few are needed, however large the selection: stop as soon as there are enough.
  const sel = tab.selection();
  const picked = [entry];
  for (const i of sel) {
    if (picked.length >= MAX_GHOST_CARDS) break;
    if (i !== entry) picked.push(i);
  }
  const total = sel.has(entry) ? sel.size : sel.size + 1;
  const items = picked.map((i) => ({
    path: tab.pathOf(i),
    modified: l.mtimes[i],
    name: l.names[i],
    dir: isDir(l, i),
    online: cloudState(l.attrs[i]) === "online",
  }));
  e.dataTransfer?.setDragImage(blankDragImage(), 0, 0);
  sourcePane = (e.target as Element | null)?.closest?.(".pane") ?? null;
  startGhost(items, total, !!tab.archive(), e.clientX, e.clientY);
}

/** A see-through picture for the browser's own drag image, so only the preview shows. */
let blank: HTMLImageElement | null = null;
export function blankDragImage(): HTMLImageElement {
  if (!blank) {
    blank = new Image();
    blank.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  }
  return blank;
}
