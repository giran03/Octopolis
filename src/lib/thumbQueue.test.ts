import { describe, expect, it } from "vitest";
import { keepsSelectionOnPress } from "./selection";
import { Cancelled, enqueue, Priority, queuedCount, runningCount } from "./thumbQueue";

/** A job that finishes only when told to, recording the order jobs start in. */
function gate(started: string[], name: string) {
  let open!: () => void;
  const done = new Promise<string>((r) => (open = () => r(name)));
  return { job: () => (started.push(name), done), open: () => open() };
}

describe("thumbnail queue", () => {
  it("runs the newest and most urgent waiting request first, and cancels ones not yet started", async () => {
    const started: string[] = [];
    // Fill every slot so the rest have to wait.
    const blockers = Array.from({ length: 6 }, (_, i) => gate(started, `busy${i}`));
    const running = blockers.map((b) => enqueue(b.job, Priority.Thumb));
    expect(runningCount()).toBe(6);

    const old = enqueue(gate(started, "old").job, Priority.Thumb);
    const warm = enqueue(gate(started, "warm").job, Priority.Prefetch);
    const gone = enqueue(gate(started, "gone").job, Priority.Thumb);
    const fresh = enqueue(gate(started, "fresh").job, Priority.Thumb);
    const icon = enqueue(gate(started, "icon").job, Priority.Icon);
    expect(queuedCount()).toBe(5);

    expect(gone.cancel()).toBe(true);
    await expect(gone.promise).rejects.toBeInstanceOf(Cancelled);
    expect(queuedCount()).toBe(4);

    // Free the slots one at a time and see who takes each.
    for (const b of blockers.slice(0, 4)) {
      b.open();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(started.slice(6)).toEqual(["icon", "fresh", "old", "warm"]);
    expect(old.cancel()).toBe(false); // already running
    blockers.slice(4).forEach((b) => b.open());
    await Promise.all(running.map((r) => r.promise));
    void [old, warm, fresh, icon];
  });
});

describe("pressing a selected item", () => {
  const sel = new Set([1, 2, 3]);
  it("keeps a multi-selection so it can all be dragged", () => {
    expect(keepsSelectionOnPress(sel, 2, { ctrl: false, shift: false })).toBe(true);
    expect(keepsSelectionOnPress(sel, 2, { ctrl: true, shift: false })).toBe(true);
  });
  it("acts at once on an unselected item, with Shift, or on a lone selected item", () => {
    expect(keepsSelectionOnPress(sel, 9, { ctrl: false, shift: false })).toBe(false);
    expect(keepsSelectionOnPress(sel, 2, { ctrl: false, shift: true })).toBe(false);
    expect(keepsSelectionOnPress(new Set([2]), 2, { ctrl: false, shift: false })).toBe(false);
  });
});
