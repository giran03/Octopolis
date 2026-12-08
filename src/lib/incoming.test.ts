import { describe, expect, it } from "vitest";
import { incomingTo } from "./incoming";

const op = (dest: string | null, done: number, total: number, state: "running" | "finished" = "running") => ({
  state,
  dest,
  doneBytes: done,
  totalBytes: total,
  doneItems: 0,
  totalItems: 0,
  label: "Copying 3 items",
});

describe("files coming into a folder", () => {
  it("adds up the operations into that folder only", () => {
    const got = incomingTo("C:\\To", [op("c:\\to", 25, 100), op("C:\\To", 25, 100), op("C:\\Else", 0, 100), op("C:\\To", 100, 100, "finished")]);
    expect(got).toEqual({ fraction: 0.25, count: 2, label: "2 operations bringing files here" });
  });

  it("counts items when sizes aren't known yet, and is null when nothing is coming", () => {
    expect(incomingTo("C:\\To", [{ ...op("C:\\To", 0, 0), doneItems: 1, totalItems: 4 }])?.fraction).toBe(0.25);
    expect(incomingTo("C:\\To", [op(null, 1, 2), op("C:\\To", 1, 1, "finished")])).toBeNull();
  });
});
