// How far along the copies and moves into one folder are, for the progress ring on the pane
// that shows it.
import { samePath } from "./paths";

export interface OpProgress {
  readonly state: "queued" | "running" | "paused" | "finished";
  readonly totalBytes: number;
  readonly doneBytes: number;
  readonly totalItems: number;
  readonly doneItems: number;
  readonly label: string;
}

export interface Incoming {
  /** 0 to 1; bytes when known, else items. */
  readonly fraction: number;
  /** How many operations are bringing files in. */
  readonly count: number;
  readonly label: string;
}

/** Combined progress of the unfinished operations whose destination is `folder`, or null for none. */
export function incomingTo(folder: string, ops: readonly (OpProgress & { dest: string | null })[]): Incoming | null {
  const mine = ops.filter((o) => o.state !== "finished" && o.dest !== null && samePath(o.dest, folder));
  if (mine.length === 0) return null;
  const bytes = mine.reduce((a, o) => [a[0] + o.doneBytes, a[1] + o.totalBytes], [0, 0]);
  const items = mine.reduce((a, o) => [a[0] + o.doneItems, a[1] + o.totalItems], [0, 0]);
  const [done, total] = bytes[1] > 0 ? bytes : items;
  const fraction = total > 0 ? Math.min(1, done / total) : 0;
  return { fraction, count: mine.length, label: mine.length === 1 ? mine[0].label : `${mine.length} operations bringing files here` };
}
