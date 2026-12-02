import { describe, expect, it } from "vitest";
import type { SpaceNode } from "./ipc";
import { buildBentoTiles, buildIcicleBars, buildIsoBlocks } from "./spaceViews";

const sample: SpaceNode = {
  name: "C:",
  path: "C:\\",
  bytes: 1000,
  files: 100,
  cached: true,
  children: [
    {
      name: "Users",
      path: "C:\\Users",
      bytes: 600,
      files: 60,
      cached: true,
      children: [
        { name: "guill", path: "C:\\Users\\guill", bytes: 450, files: 45, cached: true, children: [] },
        { name: "Public", path: "C:\\Users\\Public", bytes: 150, files: 15, cached: true, children: [] },
      ],
    },
    { name: "Windows", path: "C:\\Windows", bytes: 300, files: 30, cached: true, children: [] },
    { name: "Other", path: "", bytes: 100, files: 10, cached: true, children: [] },
  ],
};

describe("spaceViews", () => {
  it("builds 2D bento tiles covering the container with nested children for large tiles", () => {
    const tiles = buildBentoTiles(sample);
    expect(tiles).toHaveLength(3);
    const totalArea = tiles.reduce((s, t) => s + t.w * t.h, 0);
    expect(totalArea).toBeCloseTo(10000, 1);
    expect(tiles[0].node.name).toBe("Users");
    expect(tiles[0].children).toHaveLength(2);
  });

  it("scales 3D block heights monotonically by size", () => {
    const blocks = buildIsoBlocks(sample, 10, 90);
    expect(blocks).toHaveLength(3);
    expect(blocks[0].z).toBe(90);
    expect(blocks[0].z).toBeGreaterThan(blocks[1].z);
    expect(blocks[1].z).toBeGreaterThan(blocks[2].z);
    expect(blocks[2].z).toBeGreaterThanOrEqual(10);
  });

  it("builds multi-depth horizontal icicle bars within 0..100%", () => {
    const bars = buildIcicleBars(sample, 4);
    const depth1 = bars.filter((b) => b.depth === 1);
    const depth2 = bars.filter((b) => b.depth === 2);
    expect(depth1).toHaveLength(3);
    expect(depth2).toHaveLength(2);
    expect(depth1.reduce((s, b) => s + b.w, 0)).toBeCloseTo(100, 1);
    expect(depth2.reduce((s, b) => s + b.w, 0)).toBeCloseTo(60, 1);
  });
});
