import { describe, expect, it } from "vitest";
import { mergeDetails, ratingFor, starsOf } from "./detailsMerge";
import type { FileDetails } from "./ipc";

const row = (key: string, value: string, editable = false) => ({ key, name: key.replace("System.", ""), value, raw: editable ? value : "", editable });
const item = (rows: ReturnType<typeof row>[], quickOnly = false): FileDetails => ({ groups: [{ title: "Description", rows }], quickOnly });

describe("details of several items", () => {
  it("keeps what they all have, and marks differing values as mixed", () => {
    const merged = mergeDetails([
      item([row("System.Title", "A", true), row("System.Size", "1 KB"), row("System.Only", "x")]),
      item([row("System.Size", "1 KB"), row("System.Title", "B", true)]),
    ]);
    expect(merged.groups).toHaveLength(1);
    const rows = merged.groups[0].rows;
    expect(rows.map((r) => r.key)).toEqual(["System.Title", "System.Size"]);
    expect(rows[0]).toMatchObject({ value: null, raw: null, editable: true });
    expect(rows[1]).toMatchObject({ value: "1 KB", editable: false });
  });

  it("is quick-only when any item is", () => {
    expect(mergeDetails([item([]), item([], true)]).quickOnly).toBe(true);
    expect(mergeDetails([]).groups).toEqual([]);
  });
});

describe("ratings", () => {
  it("turns Windows' numbers into stars and back", () => {
    expect([null, "", "0", "1", "25", "50", "75", "99"].map(starsOf)).toEqual([0, 0, 0, 1, 2, 3, 4, 5]);
    expect([0, 1, 3, 5, 9].map(ratingFor)).toEqual(["", "1", "50", "99", "99"]);
  });
});
