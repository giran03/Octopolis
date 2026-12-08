import { describe, expect, it } from "vitest";
import { arcFrames, centerOf, dropFrames, entersFromTop, flyInto, landingFor, selectedItems, targets } from "./fly";

describe("file flights", () => {
  it("ends in the middle of a rectangle, or at a point", () => {
    expect(centerOf({ x: 10, y: 20, width: 40, height: 10 } as DOMRect)).toEqual({ x: 30, y: 25 });
    expect(centerOf({ x: 5, y: 6 })).toEqual({ x: 5, y: 6 });
  });

  it("rises above both ends, then shrinks and fades into the target", () => {
    const frames = arcFrames(0, 300, 400, 300);
    expect(frames).toHaveLength(3);
    const mid = String(frames[1].transform);
    const y = Number(/translate3d\([^,]+, (-?[\d.]+)px/.exec(mid)![1]);
    expect(y).toBeLessThan(300);
    expect(frames[2].opacity).toBe(0);
    expect(String(frames[2].transform)).toContain("translate3d(400.0px, 300.0px");
  });

  it("drops into the shelf or bin straight from above, never from the side", () => {
    const frames = dropFrames(600, 100, 100, 500, 1, 480);
    const xy = (f: Keyframe) => /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(String(f.transform))!.slice(1).map(Number);
    const [above, edge, end] = frames.slice(1).map(xy);
    // Over the target first, then only down.
    expect(above[0]).toBe(100);
    expect(edge[0]).toBe(100);
    expect(end[0]).toBe(100);
    expect(above[1]).toBeLessThan(edge[1]);
    expect(edge[1]).toBeLessThan(end[1]);
    expect(frames[2].opacity).toBe(1);
    expect(frames[3].opacity).toBe(0);
  });

  it("only box-like targets take files in from the top", () => {
    expect(entersFromTop(null)).toBe(false);
    expect(entersFromTop({ closest: (sel: string) => (sel.includes(".bin-btn") ? {} : null) } as unknown as Element)).toBe(true);
  });

  it("a drop in the other split pane comes in from above; one in the same pane doesn't", () => {
    const left = {} as Element;
    const right = {} as Element;
    // Empty list space in the right pane: no button or item under the pointer.
    const hit = { closest: (sel: string) => (sel === ".pane" ? right : null) } as unknown as Element;
    expect(landingFor(hit, 300, 200, left)).toEqual({ at: { x: 300, y: 200 }, bumpEl: null, fromTop: true });
    expect(landingFor(hit, 300, 200, right).fromTop).toBe(false);
    expect(landingFor(hit, 300, 200, null).fromTop).toBe(false);
  });

  it("does nothing without a page", () => {
    expect(selectedItems()).toEqual([]);
    expect(targets.bin()).toBeNull();
    expect(() => flyInto([], { x: 0, y: 0 })).not.toThrow();
  });
});
