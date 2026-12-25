// Groups flat project build artifact entries under their shared root project folder
// (e.g., merging `SuiDock\target` and `SuiDock\.scripts\__pycache__` under `SuiDock`).
import type { ProjectArtifact } from "./ipc";

export interface GroupedArtifactItem extends ProjectArtifact {
  /** Path relative to the group's root folder (e.g. `target` or `.scripts\__pycache__`). */
  readonly relPath: string;
}

export interface ProjectGroup {
  readonly key: string;
  readonly name: string;
  readonly rootPath: string;
  readonly totalBytes: number;
  readonly kinds: readonly string[];
  readonly items: readonly GroupedArtifactItem[];
}

function normalizeSep(p: string): string {
  return p.replace(/[\\/]+$/, "");
}

function dirOf(p: string): string {
  const clean = normalizeSep(p);
  const idx = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  return idx > 0 ? clean.slice(0, idx) : clean;
}

function baseOf(p: string): string {
  const clean = normalizeSep(p);
  const idx = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/** Finds the shallowest ancestor of `dir` present in `dirSet` in O(depth) time. */
function shallowestAncestor(dir: string, dirSet: ReadonlyMap<string, string>): string {
  let best = dir;
  let cur = dir;
  while (true) {
    const parent = dirOf(cur);
    if (parent === cur) break;
    const hit = dirSet.get(parent.toLowerCase());
    if (hit !== undefined) best = hit;
    cur = parent;
  }
  return best;
}

/**
 * Merges artifact entries whose project folder is nested inside another detected
 * project folder (e.g., `SuiDock` + `SuiDock\.scripts`). Unrelated sibling
 * projects remain separate. Runs in O(N * depth) time.
 */
export function groupProjectsByRoot(artifacts: readonly ProjectArtifact[]): ProjectGroup[] {
  if (artifacts.length === 0) return [];

  const dirMap = new Map<string, string>();
  for (const art of artifacts) {
    const dir = dirOf(art.path);
    const key = dir.toLowerCase();
    if (!dirMap.has(key)) dirMap.set(key, dir);
  }

  const buckets = new Map<string, { rootPath: string; items: GroupedArtifactItem[] }>();
  for (const art of artifacts) {
    const dir = dirOf(art.path);
    const root = shallowestAncestor(dir, dirMap);
    const key = root.toLowerCase();
    const relPath =
      art.path.toLowerCase().startsWith(key)
        ? art.path.slice(root.length).replace(/^[\\/]+/, "") || art.project
        : art.path;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { rootPath: root, items: [] };
      buckets.set(key, bucket);
    }
    bucket.items.push({ ...art, relPath });
  }

  const groups: ProjectGroup[] = [];
  for (const [key, { rootPath, items }] of buckets) {
    items.sort((a, b) => b.bytes - a.bytes);
    let totalBytes = 0;
    const kindSet = new Set<string>();
    for (const item of items) {
      totalBytes += item.bytes;
      kindSet.add(item.kind);
    }
    groups.push({
      key,
      name: baseOf(rootPath) || rootPath,
      rootPath,
      totalBytes,
      kinds: [...kindSet],
      items,
    });
  }

  groups.sort((a, b) => b.totalBytes - a.totalBytes);
  return groups;
}
