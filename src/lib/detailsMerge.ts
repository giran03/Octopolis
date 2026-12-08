// The Details page for several items at once: the properties they all have, with their value
// when it is the same everywhere and "mixed" otherwise. Plus Windows' 0–99 rating as stars.
import type { DetailRow, FileDetails } from "./ipc";

export interface MergedRow {
  readonly key: string;
  readonly name: string;
  /** The shared value, or null when the items differ. */
  readonly value: string | null;
  readonly raw: string | null;
  readonly editable: boolean;
}

export interface MergedGroup {
  readonly title: string;
  readonly rows: readonly MergedRow[];
}

const rowKey = (r: DetailRow) => r.key || r.name;

/** Properties every item has, grouped as for the first item. */
export function mergeDetails(all: readonly FileDetails[]): { groups: MergedGroup[]; quickOnly: boolean } {
  if (all.length === 0) return { groups: [], quickOnly: false };
  const byItem = all.map((d) => new Map(d.groups.flatMap((g) => g.rows).map((r) => [rowKey(r), r])));
  const groups = all[0].groups
    .map((g) => ({
      title: g.title,
      rows: g.rows.flatMap((r): MergedRow[] => {
        const k = rowKey(r);
        const same = byItem.map((m) => m.get(k));
        if (same.some((x) => !x)) return [];
        const rows = same as DetailRow[];
        const one = <T,>(f: (x: DetailRow) => T): T | null => (rows.every((x) => f(x) === f(rows[0])) ? f(rows[0]) : null);
        return [{ key: r.key, name: r.name, value: one((x) => x.value), raw: one((x) => x.raw), editable: rows.every((x) => x.editable) }];
      }),
    }))
    .filter((g) => g.rows.length > 0);
  return { groups, quickOnly: all.some((d) => d.quickOnly) };
}

/** Windows keeps ratings as 1, 25, 50, 75 and 99 for one to five stars. */
const RATING_FOR_STARS = [0, 1, 25, 50, 75, 99] as const;

export function starsOf(raw: string | null): number {
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n <= 0) return 0;
  // Windows' own bands: 1–12, 13–37, 38–62, 63–87, 88–99.
  return n < 13 ? 1 : n < 38 ? 2 : n < 63 ? 3 : n < 88 ? 4 : 5;
}

export function ratingFor(stars: number): string {
  const s = Math.max(0, Math.min(5, Math.round(stars)));
  return s === 0 ? "" : String(RATING_FOR_STARS[s]);
}
