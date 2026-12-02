// Lightweight disk space sunburst preview: renders cached/indexed folder sizes immediately and supports optional on-demand drive scanning.
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { formatSize } from "../lib/format";
import { cancelDiskSpace, diskSpaceTree, errorText, listDrives, scanDiskSpace, type Drive, type SpaceNode, type SpaceTree } from "../lib/ipc";
import { buildBentoTiles, buildIcicleBars, buildIsoBlocks, type SpaceViewMode } from "../lib/spaceViews";
import { buildSunburstArcs, findSpaceTrail, sectorColor, SUNBURST_HUB_R, type SunburstArc } from "../lib/sunburst";
import { ui } from "../state/ui";
import { workspace } from "../state/workspace";
import { Segmented, type Option as SegOption } from "./settings/controls";
import { IconClose, IconDiskSpace, IconRefresh } from "./Icons";
import { Select, type Option } from "./Select";

const VIEW_OPTIONS: readonly SegOption<SpaceViewMode>[] = [
  { value: "sunburst", label: "Sunburst" },
  { value: "bento", label: "2D Bento" },
  { value: "iso3d", label: "3D" },
  { value: "icicle", label: "Icicle" },
];

type IsoPreset = "iso" | "top" | "front" | "side";
const ISO_PRESETS: Record<IsoPreset, { x: number; z: number; label: string }> = {
  iso: { x: 54, z: -28, label: "Iso" },
  top: { x: 18, z: 0, label: "Top" },
  front: { x: 68, z: 0, label: "Front" },
  side: { x: 60, z: 45, label: "Side" },
};
const ISO_PRESET_OPTIONS: readonly SegOption<IsoPreset>[] = (Object.keys(ISO_PRESETS) as IsoPreset[]).map((k) => ({
  value: k,
  label: ISO_PRESETS[k].label,
}));

const ALL_DRIVES = "__all__";
const driveRootKey = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
const driveLabel = (d: Drive) => `${d.label || (d.kind === "removable" ? "USB drive" : "Local Disk")} (${d.root.replace(/\\$/, "")})`;

function combineAllDrives(list: readonly Drive[], perDrive: ReadonlyMap<string, SpaceNode>): { root: SpaceNode; indexedBytes: number } {
  let totalBytes = 0;
  let totalFiles = 0;
  let indexedBytes = 0;
  let anyCached = false;
  const children: SpaceNode[] = [];
  for (const d of list) {
    const cached = perDrive.get(driveRootKey(d.root));
    const used = d.totalBytes > 0 ? Math.max(0, d.totalBytes - d.freeBytes) : 0;
    const bytes = Math.max(used, cached?.bytes ?? 0);
    if (bytes <= 0) continue;
    totalBytes += bytes;
    totalFiles += cached?.files ?? 0;
    indexedBytes += cached?.bytes ?? 0;
    if (cached?.cached) anyCached = true;
    children.push({
      name: driveLabel(d),
      path: d.root,
      bytes,
      files: cached?.files ?? 0,
      cached: cached?.cached ?? true,
      children: cached?.children ?? [],
    });
  }
  children.sort((a, b) => b.bytes - a.bytes);
  return {
    root: { name: "All drives", path: ALL_DRIVES, bytes: totalBytes, files: totalFiles, cached: anyCached, children },
    indexedBytes,
  };
}

export function DiskSpaceModal(props: { root: string }) {
  const [driveRoot, setDriveRoot] = createSignal(props.root);
  const [drives] = createResource(() => listDrives().catch(() => [] as Drive[]));
  const [tree, setTree] = createSignal<SpaceTree | null>(null);
  const [indexedTotal, setIndexedTotal] = createSignal(0);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [zoomPath, setZoomPath] = createSignal(props.root);
  const [hoveredId, setHoveredId] = createSignal<string | null>(null);
  const [hoveredItem, setHoveredItem] = createSignal<{ node: SpaceNode; shareOfRoot: number } | null>(null);
  const [viewMode, setViewMode] = createSignal<SpaceViewMode>("sunburst");
  const [isoRot, setIsoRot] = createSignal({ x: ISO_PRESETS.iso.x, z: ISO_PRESETS.iso.z });
  const [isoDragging, setIsoDragging] = createSignal(false);
  let suppressIsoClick = false;
  let loadGen = 0;
  let scanAborted = false;
  const perDriveCache = new Map<string, SpaceNode>();

  const stopScan = () => {
    scanAborted = true;
    void cancelDiskSpace().catch(() => undefined);
    setTree((t) => (t?.scanning ? { ...t, scanning: false } : t));
  };

  const loadCached = async (root: string, list: readonly Drive[]) => {
    const gen = ++loadGen;
    scanAborted = true;
    void cancelDiskSpace().catch(() => undefined);
    setLoading(true);
    setError(null);
    setHoveredId(null);
    setZoomPath(root);
    try {
      if (root === ALL_DRIVES) {
        if (list.length === 0) return;
        const entries = await Promise.all(
          list.map(async (d) => [driveRootKey(d.root), (await diskSpaceTree(d.root)).root] as const),
        );
        if (gen !== loadGen) return;
        perDriveCache.clear();
        for (const [k, node] of entries) perDriveCache.set(k, node);
        const combined = combineAllDrives(list, perDriveCache);
        setTree({ root: combined.root, scanning: false, scanned: 0, total: 0 });
        setIndexedTotal(combined.indexedBytes);
      } else {
        const t = await diskSpaceTree(root);
        if (gen !== loadGen) return;
        setTree(t);
        setIndexedTotal(t.root.bytes);
      }
    } catch (e) {
      if (gen !== loadGen) return;
      setError(errorText(e));
    } finally {
      if (gen === loadGen) setLoading(false);
    }
  };

  const startScan = async () => {
    const root = driveRoot();
    const gen = ++loadGen;
    scanAborted = false;
    setError(null);
    try {
      if (root === ALL_DRIVES) {
        const list = drives() ?? [];
        const t = trail();
        // If zoomed inside a specific drive while in All drives mode, scan just that drive.
        const targets = t.length >= 2 ? list.filter((d) => driveRootKey(d.root) === driveRootKey(t[1].path)) : list;
        for (let i = 0; i < targets.length; i++) {
          if (gen !== loadGen || scanAborted) break;
          const d = targets[i];
          await scanDiskSpace(d.root, (update) => {
            if (gen !== loadGen || scanAborted) return;
            perDriveCache.set(driveRootKey(d.root), update.root);
            const combined = combineAllDrives(list, perDriveCache);
            setIndexedTotal(combined.indexedBytes);
            setTree({
              root: combined.root,
              scanning: true,
              scanned: targets.length > 1 ? i + (update.total > 0 ? update.scanned / update.total : 0) : update.scanned,
              total: targets.length > 1 ? targets.length : update.total,
            });
          });
        }
        if (gen === loadGen) setTree((cur) => (cur ? { ...cur, scanning: false } : cur));
      } else {
        await scanDiskSpace(root, (update) => {
          if (gen !== loadGen || scanAborted) return;
          setTree(update);
          setIndexedTotal(update.root.bytes);
        });
      }
    } catch (e) {
      if (gen === loadGen) setError(errorText(e));
    }
  };

  createEffect(() => {
    const root = driveRoot();
    const list = drives() ?? [];
    if (root === ALL_DRIVES && drives.loading) return;
    void loadCached(root, list);
  });

  onCleanup(() => {
    loadGen++;
    stopScan();
  });

  let dialogEl!: HTMLDivElement;
  onMount(() => dialogEl.focus());

  const currentDrive = createMemo(() => {
    const list = drives() ?? [];
    if (list.length === 0) return null;
    const root = driveRoot();
    if (root === ALL_DRIVES) {
      const t = trail();
      if (t.length >= 2) {
        const key = driveRootKey(t[1].path);
        const match = list.find((d) => driveRootKey(d.root) === key);
        if (match) return match;
      }
      return {
        root: ALL_DRIVES,
        label: "All drives",
        fileSystem: "",
        kind: "fixed" as const,
        totalBytes: list.reduce((s, d) => s + d.totalBytes, 0),
        freeBytes: list.reduce((s, d) => s + d.freeBytes, 0),
      };
    }
    const key = driveRootKey(root);
    return list.find((d) => driveRootKey(d.root) === key) ?? null;
  });

  const trail = createMemo<SpaceNode[]>(() => {
    const rootNode = tree()?.root;
    if (!rootNode) return [];
    return findSpaceTrail(rootNode, zoomPath());
  });

  const focused = createMemo<SpaceNode | null>(() => {
    const t = trail();
    return t.length ? t[t.length - 1] : null;
  });

  const arcs = createMemo<SunburstArc[]>(() => {
    const node = focused();
    return node && viewMode() === "sunburst" ? buildSunburstArcs(node) : [];
  });
  const bentoTiles = createMemo(() => {
    const node = focused();
    return node && viewMode() === "bento" ? buildBentoTiles(node) : [];
  });
  const isoBlocks = createMemo(() => {
    const node = focused();
    return node && viewMode() === "iso3d" ? buildIsoBlocks(node) : [];
  });
  const icicleBars = createMemo(() => {
    const node = focused();
    return node && viewMode() === "icicle" ? buildIcicleBars(node, 4) : [];
  });

  const clearHover = () => {
    setHoveredId(null);
    setHoveredItem(null);
  };

  const hoveredArc = createMemo(() => {
    const id = hoveredId();
    return id ? arcs().find((a) => a.id === id) ?? null : null;
  });

  const hoveredRowPath = createMemo(() => hoveredItem()?.node.path ?? hoveredArc()?.node.path ?? null);

  const driveUsedBytes = () => {
    const d = currentDrive();
    return d && d.totalBytes > 0 ? Math.max(0, d.totalBytes - d.freeBytes) : 0;
  };
  const driveUsedRatio = () => {
    const d = currentDrive();
    return d && d.totalBytes > 0 ? Math.min(1, Math.max(0, (d.totalBytes - d.freeBytes) / d.totalBytes)) : 0;
  };

  const scanning = () => tree()?.scanning ?? false;
  const cachedTotal = () => indexedTotal();
  const totalCapacity = () => (drives() ?? []).reduce((s, d) => s + d.totalBytes, 0);

  const driveOptions = createMemo<Option<string>[]>(() => [
    {
      value: ALL_DRIVES,
      label: `All drives${totalCapacity() > 0 ? ` · ${formatSize(totalCapacity())}` : ""}`,
    },
    ...(drives() ?? []).map((d) => ({
      value: d.root,
      label: `${driveLabel(d)}${d.totalBytes > 0 ? ` · ${formatSize(d.totalBytes)}` : ""}`,
    })),
  ]);

  const openFolder = (path: string) => {
    if (!path || path === ALL_DRIVES) return;
    stopScan();
    ui.closeDiskSpace();
    void workspace.activeTab()?.navigate(path);
  };

  const canGoUp = () => trail().length > 1 || (driveRoot() !== ALL_DRIVES && (drives() ?? []).length > 1);
  const upLabel = () => (trail().length > 1 ? "↑ Go up" : "↑ All drives");

  const zoomUp = () => {
    const t = trail();
    if (t.length > 1) {
      setHoveredId(null);
      setZoomPath(t[t.length - 2].path);
    } else if (driveRoot() !== ALL_DRIVES && (drives() ?? []).length > 1) {
      setDriveRoot(ALL_DRIVES);
    }
  };

  const drillInto = (node: SpaceNode) => {
    if (!node.path) return;
    if (node.children.length > 0) {
      setHoveredId(null);
      setZoomPath(node.path);
    } else if (driveRoot() === ALL_DRIVES && (drives() ?? []).some((d) => driveRootKey(d.root) === driveRootKey(node.path))) {
      setDriveRoot(node.path);
    }
  };

  const activeIsoPreset = (): IsoPreset | "" => {
    const r = isoRot();
    return (Object.keys(ISO_PRESETS) as IsoPreset[]).find((k) => ISO_PRESETS[k].x === r.x && ISO_PRESETS[k].z === r.z) ?? "";
  };

  const startOrbit = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    const startX = e.clientX;
    const startY = e.clientY;
    const base = isoRot();
    let moved = false;
    const move = (m: PointerEvent) => {
      const dx = m.clientX - startX;
      const dy = m.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) {
        moved = true;
        el.setPointerCapture(e.pointerId);
        setIsoDragging(true);
      }
      setIsoRot({
        x: Math.max(12, Math.min(80, Math.round(base.x - dy * 0.35))),
        z: Math.round(base.z - dx * 0.45),
      });
    };
    const up = () => {
      if (moved) {
        suppressIsoClick = true;
        setTimeout(() => (suppressIsoClick = false), 0);
      }
      setIsoDragging(false);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const close = () => {
    stopScan();
    ui.closeDiskSpace();
  };

  const readoutNode = () => hoveredItem()?.node ?? hoveredArc()?.node ?? focused();
  const readoutShareView = () => {
    const hi = hoveredItem();
    if (hi) return hi.shareOfRoot;
    const a = hoveredArc();
    if (a) return a.shareOfRoot;
    return focused() ? 1 : 0;
  };
  const readoutShareDrive = () => {
    const used = driveUsedBytes();
    const bytes = readoutNode()?.bytes ?? 0;
    return used > 0 ? Math.min(1, bytes / used) : 0;
  };

  const ringCircumference = 2 * Math.PI * 36;

  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialogEl}
        class="dialog space-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Disk space preview"
        tabIndex={-1}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") close();
          else if (e.key === "Backspace" && canGoUp()) zoomUp();
        }}
      >
        <header class="space-head">
          <div class="space-head-left">
            <IconDiskSpace size={18} class="space-title-icon" />
            <h2 class="space-title">Disk space</h2>
            <Show when={(drives() ?? []).length > 0}>
              <Select
                class="space-drive-select"
                label="Drive"
                value={driveRoot()}
                options={driveOptions()}
                onChange={setDriveRoot}
              />
            </Show>
          </div>

          <nav class="space-crumbs" aria-label="Zoom path">
            <Show when={driveRoot() !== ALL_DRIVES && (drives() ?? []).length > 1}>
              <button class="space-crumb" onClick={() => setDriveRoot(ALL_DRIVES)}>
                All drives
              </button>
              <span class="space-crumb-sep" aria-hidden="true">/</span>
            </Show>
            <For each={trail()}>
              {(node, i) => (
                <>
                  <Show when={i() > 0}>
                    <span class="space-crumb-sep" aria-hidden="true">/</span>
                  </Show>
                  <button
                    class="space-crumb"
                    classList={{ current: i() === trail().length - 1 }}
                    disabled={i() === trail().length - 1}
                    onClick={() => {
                      setHoveredId(null);
                      setZoomPath(node.path);
                    }}
                  >
                    {node.name}
                  </button>
                </>
              )}
            </For>
          </nav>

          <div class="space-head-actions">
            <Show
              when={!scanning()}
              fallback={
                <>
                  <span class="space-status num">
                    Scanning {Math.floor(tree()!.scanned)}/{tree()!.total}
                  </span>
                  <button class="btn small" onClick={stopScan}>
                    Stop
                  </button>
                </>
              }
            >
              <Show when={cachedTotal() > 0}>
                <span class="space-badge">{focused()?.cached ? "Cached" : "Indexed"}</span>
              </Show>
              <button class="btn small" onClick={() => void startScan()} data-tooltip="Scan folders on this drive to refresh sizes">
                <IconRefresh size={12} /> {driveRoot() === ALL_DRIVES && trail().length < 2 ? "Scan all" : cachedTotal() > 0 ? "Rescan" : "Scan drive"}
              </button>
            </Show>
            <button class="icon-btn" aria-label="Close" onClick={close}>
              <IconClose size={14} />
            </button>
          </div>
        </header>

        <div class="space-body">
          <div class="space-stage">
            <Show when={!error()} fallback={<p class="error-text">{error()}</p>}>
              <Show
                when={!loading() && (tree()?.root.bytes ?? 0) > 0}
                fallback={
                  <div class="space-empty">
                    <Show
                      when={!loading() && !scanning()}
                      fallback={<p class="muted">{scanning() ? "Scanning drive folders…" : "Reading cached sizes…"}</p>}
                    >
                      <IconDiskSpace size={34} class="space-empty-icon" />
                      <p class="space-empty-title">No cached sizes for this drive yet</p>
                      <p class="muted small">Browse folders to build the cache automatically, or scan the drive now.</p>
                      <button class="btn primary" onClick={() => void startScan()}>
                        Scan drive
                      </button>
                    </Show>
                  </div>
                }
              >
                <div class="space-view-bar">
                  <Segmented
                    label="Disk space view"
                    value={viewMode()}
                    options={VIEW_OPTIONS}
                    onChange={(v) => {
                      clearHover();
                      setViewMode(v);
                    }}
                  />
                  <Show when={viewMode() === "iso3d"}>
                    <div class="space-iso-controls">
                      <Segmented
                        label="Camera angle"
                        value={activeIsoPreset() as IsoPreset}
                        options={ISO_PRESET_OPTIONS}
                        onChange={(k) => setIsoRot({ x: ISO_PRESETS[k].x, z: ISO_PRESETS[k].z })}
                      />
                    </div>
                  </Show>
                </div>

                <div class="space-chart-wrap">
                  <Show when={viewMode() === "sunburst"}>
                  <svg class="space-svg" viewBox="-250 -250 500 500" role="img" aria-label={`Disk space chart for ${focused()?.name ?? driveRoot()}`}>
                    <For each={arcs()}>
                      {(arc) => {
                        const isHot = () => hoveredId() === arc.id;
                        const canZoom = () => !!arc.node.path && arc.node.children.length > 0;
                        return (
                          <g
                            class="space-arc-group"
                            classList={{ hot: isHot(), clickable: !!arc.node.path }}
                            data-tooltip={`${arc.node.name} — ${formatSize(arc.node.bytes)} (${(arc.shareOfRoot * 100).toFixed(1)}%)${canZoom() ? " · Click to zoom, double-click to open" : ""}`}
                            onMouseEnter={() => {
                              setHoveredId(arc.id);
                              setHoveredItem({ node: arc.node, shareOfRoot: arc.shareOfRoot });
                            }}
                            onMouseLeave={() => hoveredId() === arc.id && clearHover()}
                            onClick={() => drillInto(arc.node)}
                            onDblClick={() => openFolder(arc.node.path)}
                          >
                            <path d={arc.pathD} fill={arc.color} class="space-arc" />
                            <Show when={arc.showLabel}>
                              <text
                                class="space-arc-label"
                                x={arc.labelX}
                                y={arc.labelY}
                                transform={`rotate(${arc.labelDeg.toFixed(1)} ${arc.labelX.toFixed(1)} ${arc.labelY.toFixed(1)})`}
                              >
                                {arc.label}
                              </text>
                            </Show>
                          </g>
                        );
                      }}
                    </For>
                    <g
                      class="space-hub"
                      classList={{ clickable: canGoUp() }}
                      data-tooltip={canGoUp() ? (trail().length > 1 ? "Go up one folder (Backspace)" : "View all drives (Backspace)") : undefined}
                      onClick={zoomUp}
                      onMouseEnter={clearHover}
                    >
                      <circle cx="0" cy="0" r={SUNBURST_HUB_R} />
                      <text class="space-hub-name" y={canGoUp() ? -10 : -4}>
                        {focused()?.name}
                      </text>
                      <text class="space-hub-size num" y={canGoUp() ? 8 : 14}>
                        {formatSize(focused()?.bytes ?? 0)}
                      </text>
                      <Show when={canGoUp()}>
                        <text class="space-hub-up" y="25">
                          {upLabel()}
                        </text>
                      </Show>
                    </g>
                  </svg>
                  </Show>

                  <Show when={viewMode() === "bento"}>
                    <div class="space-bento" role="img" aria-label={`2D bento disk space layout for ${focused()?.name ?? driveRoot()}`}>
                      <For each={bentoTiles()}>
                        {(tile) => {
                          const canZoom = () => !!tile.node.path && tile.node.children.length > 0;
                          const isHot = () => hoveredId() === tile.id || (!!tile.node.path && hoveredRowPath() === tile.node.path);
                          return (
                            <button
                              class="space-bento-tile"
                              classList={{ hot: isHot(), clickable: !!tile.node.path }}
                              style={{
                                left: `${tile.x}%`,
                                top: `${tile.y}%`,
                                width: `${tile.w}%`,
                                height: `${tile.h}%`,
                                "--tile-color": tile.color,
                              }}
                              data-tooltip={`${tile.node.name} — ${formatSize(tile.node.bytes)} (${(tile.shareOfRoot * 100).toFixed(1)}%)${canZoom() ? " · Click to zoom, double-click to open" : ""}`}
                              onMouseEnter={() => {
                                setHoveredId(tile.id);
                                setHoveredItem({ node: tile.node, shareOfRoot: tile.shareOfRoot });
                              }}
                              onMouseLeave={() => hoveredId() === tile.id && clearHover()}
                              onClick={() => drillInto(tile.node)}
                              onDblClick={() => openFolder(tile.node.path)}
                            >
                              <div class="space-bento-card">
                                <Show when={tile.children.length > 0}>
                                  <div class="space-bento-subgrid" aria-hidden="true">
                                    <For each={tile.children}>
                                      {(sub) => (
                                        <span
                                          class="space-bento-sub"
                                          style={{
                                            left: `${sub.x}%`,
                                            top: `${sub.y}%`,
                                            width: `${sub.w}%`,
                                            height: `${sub.h}%`,
                                            background: sub.color,
                                          }}
                                        />
                                      )}
                                    </For>
                                  </div>
                                </Show>
                                <Show when={tile.w >= 9 && tile.h >= 8}>
                                  <div class="space-bento-meta">
                                    <span class="space-bento-name">{tile.node.name}</span>
                                    <Show when={tile.w >= 14 && tile.h >= 13}>
                                      <span class="space-bento-size num">
                                        {formatSize(tile.node.bytes)} · {(tile.shareOfRoot * 100).toFixed(0)}%
                                      </span>
                                    </Show>
                                  </div>
                                </Show>
                              </div>
                            </button>
                          );
                        }}
                      </For>
                    </div>
                  </Show>

                  <Show when={viewMode() === "iso3d"}>
                    <div class="space-iso-stage" classList={{ dragging: isoDragging() }} onPointerDown={startOrbit}>
                      <div
                        class="space-iso-plane"
                        style={{ transform: `rotateX(${isoRot().x}deg) rotateZ(${isoRot().z}deg)` }}
                      >
                        <For each={isoBlocks()}>
                          {(b) => {
                            const canZoom = () => !!b.node.path && b.node.children.length > 0;
                            const isHot = () => hoveredId() === b.id || (!!b.node.path && hoveredRowPath() === b.node.path);
                            return (
                              <button
                                class="space-iso-block"
                                classList={{ hot: isHot(), clickable: !!b.node.path }}
                                style={{
                                  left: `${b.x}%`,
                                  top: `${b.y}%`,
                                  width: `${b.w}%`,
                                  height: `${b.h}%`,
                                  "--iso-z": `${b.z}px`,
                                  "--tile-color": b.color,
                                }}
                                data-tooltip={`${b.node.name} — ${formatSize(b.node.bytes)} (${(b.shareOfRoot * 100).toFixed(1)}%)${canZoom() ? " · Click to zoom, double-click to open" : ""}`}
                                onMouseEnter={() => {
                                  setHoveredId(b.id);
                                  setHoveredItem({ node: b.node, shareOfRoot: b.shareOfRoot });
                                }}
                                onMouseLeave={() => hoveredId() === b.id && clearHover()}
                                onClick={() => !suppressIsoClick && drillInto(b.node)}
                                onDblClick={() => !suppressIsoClick && openFolder(b.node.path)}
                              >
                                <span class="space-iso-face space-iso-top">
                                  <Show when={b.w >= 14 && b.h >= 14}>
                                    <span class="space-iso-label">{b.node.name}</span>
                                    <Show when={b.w >= 20 && b.h >= 20}>
                                      <span class="space-iso-size num">{formatSize(b.node.bytes)}</span>
                                    </Show>
                                  </Show>
                                </span>
                                <span class="space-iso-face space-iso-front" />
                                <span class="space-iso-face space-iso-back" />
                                <span class="space-iso-face space-iso-side" />
                                <span class="space-iso-face space-iso-left" />
                              </button>
                            );
                          }}
                        </For>
                      </div>
                    </div>
                  </Show>

                  <Show when={viewMode() === "icicle"}>
                    <div class="space-icicle" role="img" aria-label={`Icicle hierarchy for ${focused()?.name ?? driveRoot()}`}>
                      <button
                        class="space-icicle-root"
                        classList={{ clickable: canGoUp() }}
                        onClick={zoomUp}
                        onMouseEnter={clearHover}
                      >
                        <span>{focused()?.name}</span>
                        <span class="num">{formatSize(focused()?.bytes ?? 0)}</span>
                      </button>
                      <For each={[1, 2, 3, 4]}>
                        {(depth) => (
                          <div class="space-icicle-row">
                            <For each={icicleBars().filter((b) => b.depth === depth)}>
                              {(bar) => {
                                const canZoom = () => !!bar.node.path && bar.node.children.length > 0;
                                const isHot = () => hoveredId() === bar.id || (!!bar.node.path && hoveredRowPath() === bar.node.path);
                                return (
                                  <button
                                    class="space-icicle-bar"
                                    classList={{ hot: isHot(), clickable: !!bar.node.path }}
                                    style={{
                                      left: `${bar.x}%`,
                                      width: `${bar.w}%`,
                                      background: bar.color,
                                    }}
                                    data-tooltip={`${bar.node.name} — ${formatSize(bar.node.bytes)} (${(bar.shareOfRoot * 100).toFixed(1)}%)${canZoom() ? " · Click to zoom, double-click to open" : ""}`}
                                    onMouseEnter={() => {
                                      setHoveredId(bar.id);
                                      setHoveredItem({ node: bar.node, shareOfRoot: bar.shareOfRoot });
                                    }}
                                    onMouseLeave={() => hoveredId() === bar.id && clearHover()}
                                    onClick={() => drillInto(bar.node)}
                                    onDblClick={() => openFolder(bar.node.path)}
                                  >
                                    <Show when={bar.w >= 6}>
                                      <span class="space-icicle-label">{bar.node.name}</span>
                                    </Show>
                                    <Show when={bar.w >= 14}>
                                      <span class="space-icicle-size num">{formatSize(bar.node.bytes)}</span>
                                    </Show>
                                  </button>
                                );
                              }}
                            </For>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>

                <Show when={readoutNode()}>
                  {(node) => (
                    <div class="space-readout">
                      <div class="space-readout-main">
                        <span class="space-readout-name">{node().path || node().name}</span>
                        <span class="space-readout-stats num muted">
                          {formatSize(node().bytes)} · {(readoutShareView() * 100).toFixed(1)}% of view
                          <Show when={driveUsedBytes() > 0}> · {(readoutShareDrive() * 100).toFixed(1)}% of used</Show>
                          {" · "}
                          {node().files.toLocaleString()} files
                        </span>
                      </div>
                      <Show when={node().path && node().path !== ALL_DRIVES}>
                        <button class="btn small" onClick={() => openFolder(node().path)}>
                          Open folder
                        </button>
                      </Show>
                    </div>
                  )}
                </Show>
              </Show>
            </Show>
          </div>

          <aside class="space-rail" aria-label="Drive details">
            <Show when={currentDrive()}>
              {(d) => (
                <section class="space-usage">
                  <div class="space-gauge-row">
                    <svg class="space-gauge" viewBox="0 0 92 92" aria-hidden="true">
                      <circle class="space-gauge-track" cx="46" cy="46" r="36" />
                      <circle
                        class="space-gauge-fill"
                        classList={{ full: driveUsedRatio() > 0.9 }}
                        cx="46"
                        cy="46"
                        r="36"
                        stroke-dasharray={String(ringCircumference)}
                        stroke-dashoffset={ringCircumference * (1 - driveUsedRatio())}
                      />
                      <text class="space-gauge-pct num" x="46" y="45">
                        {Math.round(driveUsedRatio() * 100)}%
                      </text>
                      <text class="space-gauge-sub" x="46" y="59">
                        used
                      </text>
                    </svg>
                    <dl class="space-kv">
                      <div>
                        <dt>Used</dt>
                        <dd class="num">{formatSize(driveUsedBytes())}</dd>
                      </div>
                      <div>
                        <dt>Free</dt>
                        <dd class="num">{formatSize(d().freeBytes)}</dd>
                      </div>
                      <div>
                        <dt>Capacity</dt>
                        <dd class="num">{formatSize(d().totalBytes)}</dd>
                      </div>
                      <div>
                        <dt>Indexed</dt>
                        <dd class="num">{formatSize(cachedTotal())}</dd>
                      </div>
                    </dl>
                  </div>
                </section>
              )}
            </Show>

            <section class="space-list-section">
              <div class="space-list-head">
                <span>{focused()?.path === ALL_DRIVES ? "Drives" : `Folders in ${focused()?.name ?? driveRoot()}`}</span>
                <span class="muted small num">{focused()?.children.length ?? 0}</span>
              </div>
              <div class="space-list">
                <For each={focused()?.children ?? []}>
                  {(child, idx) => {
                    const isOther = () => child.name === "Other" && child.path === "";
                    const share = () => {
                      const total = focused()?.bytes ?? 0;
                      return total > 0 ? child.bytes / total : 0;
                    };
                    const pct = () => share() * 100;
                    const arcMatch = () => arcs().find((a) => a.depth === 1 && a.node === child);
                    const isHot = () =>
                      (hoveredRowPath() && child.path === hoveredRowPath()) ||
                      hoveredItem()?.node === child ||
                      (arcMatch() && hoveredId() === arcMatch()!.id);
                    return (
                      <button
                        class="space-row"
                        classList={{ hot: !!isHot() }}
                        disabled={isOther()}
                        onMouseEnter={() => {
                          if (arcMatch()) setHoveredId(arcMatch()!.id);
                          setHoveredItem({ node: child, shareOfRoot: share() });
                        }}
                        onMouseLeave={() => hoveredItem()?.node === child && clearHover()}
                        onClick={() => drillInto(child)}
                        onDblClick={() => openFolder(child.path)}
                        data-tooltip={child.path || undefined}
                        data-tooltip-truncated=".space-row-name"
                      >
                        <span class="space-dot" style={{ background: sectorColor(idx(), 1, isOther()) }} />
                        <span class="space-row-body">
                          <span class="space-row-top">
                            <span class="space-row-name">{child.name}</span>
                            <span class="space-row-size num">{formatSize(child.bytes)}</span>
                          </span>
                          <span class="space-row-bar">
                            <span style={{ width: `${Math.min(100, pct()).toFixed(1)}%`, background: sectorColor(idx(), 1, isOther()) }} />
                          </span>
                        </span>
                        <span class="space-row-pct num muted">{pct().toFixed(0)}%</span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
