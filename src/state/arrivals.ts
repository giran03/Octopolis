// Files on the move between folders: the ones just arrived settle into their new list with a short
// animation, and the ones being moved away fade back until they leave. Rows look themselves up by
// path; the sets are tiny and short-lived, so each lookup is one map read.
import { createRoot, createSignal } from "solid-js";
import { settings } from "./settings";

/** How long a new arrival counts as new: long enough for the destination list to reload. */
export const ARRIVAL_MS = 1600;
/** A move that never finishes (an error, a closed dialog) stops looking like it's leaving after this. */
export const DEPARTURE_MS = 15000;
/** Later arrivals start a little after earlier ones, up to this many steps. */
const MAX_STAGGER = 12;

const key = (path: string) => path.toLowerCase();

const motionOn = () =>
  settings.transferMotion() && (typeof document === "undefined" || !document.documentElement.classList.contains("reduce-motion"));

export const arrivals = createRoot(() => {
  const [arrived, setArrived] = createSignal<ReadonlyMap<string, number>>(new Map());
  const [leaving, setLeaving] = createSignal<ReadonlySet<string>>(new Set());

  const without = <T,>(m: ReadonlyMap<string, T>, keys: readonly string[]) => {
    const next = new Map(m);
    for (const k of keys) next.delete(k);
    return next;
  };

  /** The move is over: whatever is still there looks normal again. */
  const settle = (paths: readonly string[]) => {
    const keys = new Set(paths.map(key));
    if (![...keys].some((k) => leaving().has(k))) return;
    setLeaving((s) => new Set([...s].filter((k) => !keys.has(k))));
  };

  return {
    /** Marks `paths` as just arrived; their rows animate in, in this order. */
    arrive(paths: readonly string[]) {
      if (!paths.length || !motionOn()) return;
      const keys = paths.map(key);
      setArrived((m) => {
        const next = new Map(m);
        keys.forEach((k, i) => next.set(k, Math.min(i, MAX_STAGGER)));
        return next;
      });
      setTimeout(() => setArrived((m) => without(m, keys)), ARRIVAL_MS);
    },
    /** The order an item arrived in (for its delay), or null when it didn't just arrive. */
    arrivalOf: (path: string): number | null => arrived().get(key(path)) ?? null,
    /** Marks `paths` as being moved away until `settle` is called for them. */
    leave(paths: readonly string[]) {
      if (!paths.length || !motionOn()) return;
      const keys = paths.map(key);
      setLeaving((s) => new Set([...s, ...keys]));
      setTimeout(() => settle(paths), DEPARTURE_MS);
    },
    settle,
    isLeaving: (path: string): boolean => leaving().has(key(path)),
  };
});
