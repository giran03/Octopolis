// Layout helpers for Disk Space Preview's 2D Bento, 3D Extruded Blocks, and Icicle views.
import type { SpaceNode } from "./ipc";
import { sectorColor } from "./sunburst";
import { squarify, type Rect } from "./treemap";

export type SpaceViewMode = "sunburst" | "bento" | "iso3d" | "icicle";

export interface BentoTile {
  readonly id: string;
  readonly node: SpaceNode;
  readonly topIndex: number;
  readonly color: string;
  readonly shareOfRoot: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly children: readonly BentoSubTile[];
}

export interface BentoSubTile {
  readonly id: string;
  readonly node: SpaceNode;
  readonly color: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface IsoBlock {
  readonly id: string;
  readonly node: SpaceNode;
  readonly topIndex: number;
  readonly color: string;
  readonly shareOfRoot: number;
  /** Percentage coordinates (0..100) on the 3D base plane. */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** Extrusion height in px. */
  readonly z: number;
}

export interface IcicleBar {
  readonly id: string;
  readonly node: SpaceNode;
  readonly depth: number;
  readonly topIndex: number;
  readonly color: string;
  readonly shareOfRoot: number;
  /** Horizontal percentage (0..100). */
  readonly x: number;
  readonly w: number;
}

const isOtherNode = (n: SpaceNode) => n.name === "Other" && n.path === "";

/** Builds 2D squarified bento tiles (with nested sub-tiles inside larger blocks). */
export function buildBentoTiles(root: SpaceNode, box: Rect = { x: 0, y: 0, w: 100, h: 100 }): BentoTile[] {
  const total = root.bytes;
  if (total <= 0 || root.children.length === 0) return [];
  const tiles = squarify(root.children, (n) => n.bytes, box);
  return tiles.map((t, i) => {
    const other = isOtherNode(t.item);
    const color = sectorColor(i, 1, other);
    const shareOfRoot = t.item.bytes / total;
    const sub =
      t.w >= 18 && t.h >= 18 && t.item.children.length > 0
        ? squarify(t.item.children.slice(0, 8), (c) => c.bytes, { x: 0, y: 0, w: 100, h: 100 }).map((s, j) => ({
            id: `${t.item.path || t.item.name}::${j}`,
            node: s.item,
            color: sectorColor(i, 2, isOtherNode(s.item)),
            x: s.x,
            y: s.y,
            w: s.w,
            h: s.h,
          }))
        : [];
    return {
      id: t.item.path || `${t.item.name}::${i}`,
      node: t.item,
      topIndex: i,
      color,
      shareOfRoot,
      x: t.x,
      y: t.y,
      w: t.w,
      h: t.h,
      children: sub,
    };
  });
}

/** Builds 3D extruded treemap blocks with footprint and Z-height proportional to size. */
export function buildIsoBlocks(root: SpaceNode, minZ = 12, maxZ = 92): IsoBlock[] {
  const total = root.bytes;
  if (total <= 0 || root.children.length === 0) return [];
  const tiles = squarify(root.children, (n) => n.bytes, { x: 0, y: 0, w: 100, h: 100 });
  const maxShare = tiles.reduce((m, t) => Math.max(m, t.item.bytes / total), 0) || 1;
  return tiles.map((t, i) => {
    const shareOfRoot = t.item.bytes / total;
    const norm = Math.sqrt(shareOfRoot / maxShare);
    const z = Math.round(minZ + norm * (maxZ - minZ));
    return {
      id: t.item.path || `${t.item.name}::${i}`,
      node: t.item,
      topIndex: i,
      color: sectorColor(i, 1, isOtherNode(t.item)),
      shareOfRoot,
      x: t.x,
      y: t.y,
      w: t.w,
      h: t.h,
      z,
    };
  });
}

/** Builds multi-depth horizontal icicle bars up to `maxDepth` levels. */
export function buildIcicleBars(root: SpaceNode, maxDepth = 4): IcicleBar[] {
  const total = root.bytes;
  if (total <= 0 || root.children.length === 0) return [];
  const out: IcicleBar[] = [];

  const walk = (node: SpaceNode, depth: number, startX: number, spanW: number, topIndex: number) => {
    if (depth > maxDepth || node.children.length === 0 || node.bytes <= 0) return;
    let x = startX;
    node.children.forEach((child, idx) => {
      if (child.bytes <= 0) return;
      const w = (child.bytes / node.bytes) * spanW;
      if (w < 0.35) {
        x += w;
        return;
      }
      const ti = depth === 1 ? idx : topIndex;
      out.push({
        id: `${depth}:${child.path || `${child.name}::${idx}`}`,
        node: child,
        depth,
        topIndex: ti,
        color: sectorColor(ti, depth, isOtherNode(child)),
        shareOfRoot: child.bytes / total,
        x,
        w,
      });
      walk(child, depth + 1, x, w, ti);
      x += w;
    });
  };

  walk(root, 1, 0, 100, 0);
  return out;
}
