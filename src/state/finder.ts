// What the search-bar finder remembers: recent searches, and the files and folders opened from it
// (which come back as suggestions and rank higher next time).
import { createRoot, createSignal } from "solid-js";
import { loadJson, saveJson } from "./settings";

const QUERIES_KEY = "octopolis.finder.queries.v1";
const OPENED_KEY = "octopolis.finder.opened.v1";
const FOLDER_QUERIES_KEY = "octopolis.finder.folderQueries.v1";
const MAX_QUERIES = 8;
/** Searches kept per folder, and folders kept. */
const MAX_FOLDER_QUERIES = 5;
const MAX_FOLDERS = 100;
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

type FolderQueries = Record<string, string[]>;

const cleanFolderQueries = (raw: unknown): FolderQueries => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: FolderQueries = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_FOLDERS)) {
    const qs = Array.isArray(v) ? v.filter((q): q is string => typeof q === "string" && q.trim() !== "").slice(0, MAX_FOLDER_QUERIES) : [];
    if (qs.length) out[k] = qs;
  }
  return out;
};

const withQuery = (list: readonly string[], q: string, max: number) => [q, ...list.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, max);

/** How much a remembered use still counts at `now`. */
export const weightOf = (o: Opened, now: number) => o.count * Math.pow(0.5, Math.max(0, now - o.last) / HALF_LIFE_MS);

export const finder = createRoot(() => {
  const [queries, setQueries] = createSignal<readonly string[]>(cleanQueries(loadJson<unknown>(QUERIES_KEY, [])));
  const [opened, setOpened] = createSignal<readonly Opened[]>(cleanOpened(loadJson<unknown>(OPENED_KEY, [])));
  const [folderQueries, setFolderQueries] = createSignal<FolderQueries>(cleanFolderQueries(loadJson<unknown>(FOLDER_QUERIES_KEY, {})));
  const key = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();

  return {
    queries,
    opened,
    /** Remembers a search that led somewhere, newest first, and in which folder it was made. */
    rememberQuery(q: string, folder?: string) {
      const t = q.trim();
      if (!t) return;
      const next = withQuery(queries(), t, MAX_QUERIES);
      setQueries(next);
      saveJson(QUERIES_KEY, next);
      if (!folder) return;
      const k = key(folder);
      const { [k]: mine = [], ...others } = folderQueries();
      // Newest folder first, so the oldest folder falls off when the map is full.
      const map: FolderQueries = { [k]: withQuery(mine, t, MAX_FOLDER_QUERIES), ...Object.fromEntries(Object.entries(others).slice(0, MAX_FOLDERS - 1)) };
      setFolderQueries(map);
      saveJson(FOLDER_QUERIES_KEY, map);
    },
    /** Recent searches for `folder`: the ones made there first, then the rest. */
    queriesFor(folder?: string): string[] {
      const mine = folder ? folderQueries()[key(folder)] ?? [] : [];
      const seen = new Set<string>();
      return [...mine, ...queries()].filter((q) => !seen.has(q.toLowerCase()) && !!seen.add(q.toLowerCase())).slice(0, MAX_QUERIES);
    },
    forgetQuery(q: string) {
      const next = queries().filter((x) => x !== q);
      setQueries(next);
      saveJson(QUERIES_KEY, next);
      const map = Object.fromEntries(
        Object.entries(folderQueries())
          .map(([k, v]) => [k, v.filter((x) => x !== q)] as const)
          .filter(([, v]) => v.length > 0),
      );
      setFolderQueries(map);
      saveJson(FOLDER_QUERIES_KEY, map);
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
