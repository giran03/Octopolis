// What the search-bar finder remembers: recent searches, and the files and folders opened from it
// (which come back as suggestions and rank higher next time).
import { createRoot, createSignal } from "solid-js";
import { loadJson, saveJson } from "./settings";

const QUERIES_KEY = "octopolis.finder.queries.v1";
const OPENED_KEY = "octopolis.finder.opened.v1";
const MAX_QUERIES = 8;
const MAX_OPENED = 200;
/** A use counts half as much after this long. */
const HALF_LIFE_MS = 14 * 24 * 3600 * 1000;

export interface Opened {
  readonly path: string;
  readonly dir: boolean;
  readonly count: number;
  readonly last: number;
}

const cleanQueries = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((q): q is string => typeof q === "string" && q.trim() !== "").slice(0, MAX_QUERIES) : []);

const cleanOpened = (raw: unknown): Opened[] =>
  Array.isArray(raw)
    ? raw
        .filter((o): o is Opened => !!o && typeof o.path === "string" && typeof o.count === "number" && typeof o.last === "number")
        .map((o) => ({ path: o.path, dir: o.dir === true, count: o.count, last: o.last }))
        .slice(0, MAX_OPENED)
    : [];

/** How much a remembered use still counts at `now`. */
export const weightOf = (o: Opened, now: number) => o.count * Math.pow(0.5, Math.max(0, now - o.last) / HALF_LIFE_MS);

export const finder = createRoot(() => {
  const [queries, setQueries] = createSignal<readonly string[]>(cleanQueries(loadJson<unknown>(QUERIES_KEY, [])));
  const [opened, setOpened] = createSignal<readonly Opened[]>(cleanOpened(loadJson<unknown>(OPENED_KEY, [])));
  const key = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();

  return {
    queries,
    opened,
    /** Remembers a search that led somewhere, newest first. */
    rememberQuery(q: string) {
      const t = q.trim();
      if (!t) return;
      const next = [t, ...queries().filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, MAX_QUERIES);
      setQueries(next);
      saveJson(QUERIES_KEY, next);
    },
    forgetQuery(q: string) {
      const next = queries().filter((x) => x !== q);
      setQueries(next);
      saveJson(QUERIES_KEY, next);
    },
    /** Remembers that `path` was opened from the finder. */
    rememberOpen(path: string, dir: boolean, now = Date.now()) {
      const k = key(path);
      const prev = opened().find((o) => key(o.path) === k);
      const entry: Opened = { path, dir, count: (prev?.count ?? 0) + 1, last: now };
      // Keep the most used when the list is full, not just the newest.
      const rest = opened().filter((o) => key(o.path) !== k);
      const next = [entry, ...rest].sort((a, b) => weightOf(b, now) - weightOf(a, now)).slice(0, MAX_OPENED);
      setOpened(next);
      saveJson(OPENED_KEY, next);
    },
    forgetOpened(path: string) {
      const k = key(path);
      const next = opened().filter((o) => key(o.path) !== k);
      setOpened(next);
      saveJson(OPENED_KEY, next);
    },
    /** How often (decayed) `path` was opened from the finder; 0 if never. */
    used(path: string, now = Date.now()): number {
      const k = key(path);
      const o = opened().find((x) => key(x.path) === k);
      return o ? weightOf(o, now) : 0;
    },
    /** Remembered items inside `root`, most used first. */
    openedBelow(root: string, now = Date.now()): Opened[] {
      const r = key(root);
      const prefix = r.endsWith(":") ? `${r}\\` : `${r}\\`;
      return opened()
        .filter((o) => key(o.path).startsWith(prefix))
        .sort((a, b) => weightOf(b, now) - weightOf(a, now));
    },
  };
});
