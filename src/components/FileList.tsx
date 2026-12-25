// Virtualized details list. Only the visible rows (plus overscan) exist in the
// DOM; the same row nodes are reused as the list scrolls.
import { batch, createEffect, createMemo, createSignal, For, Index, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import * as A from "../actions";
import { formatDate, formatSize, typeLabel, withoutExtension } from "../lib/format";
import { ATTR_REPARSE, baseOf, cloudState, dirOf, isDir, isHidden } from "../lib/listing";
import { allColumnsInOrder, attributeLetters, clampWidth, columnDef, DEFAULT_COLUMNS, gridTemplate, moveColumn, OPTIONAL_COLUMNS, stepColumn, toggleColumn, visibleColumns, type ColumnKey } from "../lib/columns";
import { baseName, extensionOf, parentPath, sameVolume, samePath } from "../lib/paths";
import { keepsSelectionOnPress, rowsInBand, selectAt } from "../lib/selection";
import { createMarquee } from "./marquee";
import { createDirTags, TagMarks } from "./Tags";
import type { SortKey } from "../lib/sort";
import { compare } from "../state/compare";
import { ops } from "../state/ops";
import { createTab, type TabModel } from "../state/tab";
import { ui, type MenuEntry } from "../state/ui";
import { settings } from "../state/settings";
import { sidebar } from "../state/sidebar";
import { isPinned } from "../lib/sidebar";
import { iconFor } from "../state/icons";
import { cancelPendingPress, cancelSpring, carriesPaths, clickOnRelease, DRAG_MIME, dragRaw, dragState, isExternalDrag, onDragReset, springLoad, springTarget } from "../state/drag";
import { startTabGhost } from "../state/dragGhost";
import { arrivals } from "../state/arrivals";
import { readDrop } from "../lib/webdrop";
import { fileIconSpec } from "../lib/fileicons";
import { RenameInput } from "./RenameInput";
import { FileGlyph, FileIcon, FolderEmoji, Glyph, MaterialIcon } from "./Icons";
import { folderIcons } from "../state/folderIcons";
import { keybindings } from "../state/keybindings";

/** Row height in pixels, from the density setting. */
const rowHeight = () => settings.rowPx();
const OVERSCAN = 6;

/** Scroll offset per tab, so switching tabs returns to the same place. */
const scrollMemory = new WeakMap<TabModel, number>();
/** Paths being dragged (dragover can't read the payload, only its types). */
let dragging: readonly string[] = [];
let draggingArchive: string | null = null;

/** A sortable column header. */
function HeadButton(props: { label: string; sortKey: SortKey; tab: TabModel; end?: boolean; canSort?: () => boolean }) {
  const sorted = () => props.tab.sort().key === props.sortKey;
  return (
    <button
      class={`col-head col-${props.sortKey}`}
      role="columnheader"
      aria-sort={sorted() ? (props.tab.sort().dir === 1 ? "ascending" : "descending") : "none"}
      classList={{ end: props.end, sorted: sorted() }}
      onClick={() => {
        if (props.canSort && !props.canSort()) return;
        props.tab.sortBy(props.sortKey);
      }}
    >
      <span>{props.label}</span>
      <Show when={sorted()}>
        <span class="sort-arrow">{props.tab.sort().dir === 1 ? <Glyph code="E70E" size={9} /> : <Glyph code="E70D" size={9} />}</span>
      </Show>
    </button>
  );
}

export interface ListHandle {
  ensureVisible: (pos: number) => void;
  pageRows: () => number;
  /** Grid view only: items per row. */
  columns?: () => number;
  /** Bento view only: the item above (-1) or below (1) one, since rows hold different numbers of items. */
  vertical?: (pos: number, dir: 1 | -1) => number;
}

let listSerial = 0;

export function FileList(props: { tab: TabModel; active: boolean; onReady: (h: ListHandle) => void }) {
  let scroller!: HTMLDivElement;
  /** Row ids for aria-activedescendant, unique per list. */
  const idBase = ++listSerial;
  const rowId = (pos: number) => `fl${idBase}-r${pos}`;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [height, setHeight] = createSignal(600);
  const [dropTarget, setDropTarget] = createSignal<number | "list" | null>(null);
  const [dropCopy, setDropCopy] = createSignal(false);
  // If a drag ends without this list seeing it (its row was removed mid-drag), clear the drop highlight.
  onCleanup(
    onDragReset(() => {
      dragging = [];
      draggingArchive = null;
      setDropTarget(null);
      setDropCopy(false);
    }),
  );
  /** A ghost row at the end of the list previews dropped items landing in this folder. */
  const ghostItems = () =>
    dropTarget() === "list" && !tab().archive() ? dragState.paths : [];
  const showGhost = () => ghostItems().some((p) => !samePath(parentPath(p) ?? "", tab().path()));

  const tab = () => props.tab;
  const showCommitColumn = () => settings.showCommits() && !!tab().git();
  const view = () => tab().view();
  const first = () => Math.max(0, Math.floor(scrollTop() / rowHeight()) - OVERSCAN);
  const slotCount = createMemo(() => Math.max(0, Math.min(view().length - first(), Math.ceil(height() / rowHeight()) + OVERSCAN * 2)));
  const slots = createMemo(() => Array.from({ length: slotCount() }, (_, i) => i));

  const ensureVisible = (pos: number) => {
    const top = pos * rowHeight();
    const bottom = top + rowHeight();
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
  };

  // Tags of the items in this folder (search results span folders, so they show none).
  const dirTags = createDirTags(() => (tab().search() || tab().archive() ? null : tab().path()));

  // ----- columns -----
  const [paneWidth, setPaneWidth] = createSignal(0);
  /** Widths while a resize drag is under way; saved to settings when it ends. */
  const [dragWidths, setDragWidths] = createSignal<Readonly<Record<string, number>> | null>(null);
  const [dragCol, setDragCol] = createSignal<ColumnKey | null>(null);
  const [dropCol, setDropCol] = createSignal<{ key: ColumnKey; place: "before" | "after" } | null>(null);
  let headEl!: HTMLDivElement;
  let suppressHeadClick = false;
  const widths = () => dragWidths() ?? settings.columnWidths();
  const columns = createMemo(() => visibleColumns(settings.fileColumns(), paneWidth(), showCommitColumn()));
  const startResize = (e: PointerEvent, key: ColumnKey) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = widths()[key] ?? columnDef(key).width;
    const scale = settings.uiScale() / 100;
    // The handle sits on the column's left edge, so dragging left widens it.
    const move = (m: PointerEvent) => setDragWidths({ ...settings.columnWidths(), [key]: clampWidth(key, startW + (startX - m.clientX) / scale) });
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      const done = dragWidths();
      setDragWidths(null);
      if (done) settings.set({ columnWidths: done });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const startReorder = (e: PointerEvent, key: ColumnKey) => {
    if (e.button !== 0 || key === "commit") return;
    if (e.target instanceof Element && e.target.closest(".col-resizer")) return;
    const startX = e.clientX;
    let dragging = false;
    let currentDrop: { key: ColumnKey; place: "before" | "after" } | null = null;
    const headerRects = Array.from(headEl.querySelectorAll<HTMLElement>(".col-head-wrap[data-col]"))
      .map((node) => ({ key: node.dataset.col as ColumnKey, rect: node.getBoundingClientRect() }))
      .filter((h) => h.key !== "commit");

    const resolveDrop = (clientX: number) => {
      for (const { key: k, rect: r } of headerRects) {
        if (clientX >= r.left && clientX <= r.right) {
          return { key: k, place: clientX < r.left + r.width / 2 ? ("before" as const) : ("after" as const) };
        }
      }
      return null;
    };

    const move = (m: PointerEvent) => {
      if (!dragging && Math.abs(m.clientX - startX) < 5) return;
      dragging = true;
      setDragCol(key);
      currentDrop = resolveDrop(m.clientX);
      setDropCol(currentDrop);
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (dragging) {
        suppressHeadClick = true;
        window.setTimeout(() => {
          suppressHeadClick = false;
        }, 0);
        if (currentDrop && currentDrop.key !== key) {
          settings.set({ fileColumns: moveColumn(settings.fileColumns(), key, currentDrop.key, currentDrop.place) });
        }
      }
      setDragCol(null);
      setDropCol(null);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const resetWidth = (key: ColumnKey) => {
    const { [key]: _gone, ...rest } = settings.columnWidths();
    settings.set({ columnWidths: rest });
  };
  const measureFitWidth = (key: ColumnKey): number => {
    const def = columnDef(key);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return def.width;
    const scale = Math.max(0.1, settings.uiScale() / 100);
    const bodyStyle = getComputedStyle(scroller);
    ctx.font = `${bodyStyle.fontWeight} ${bodyStyle.fontSize} ${bodyStyle.fontFamily}`;
    let maxW = ctx.measureText(def.label).width + 32;
    const cells = scroller.querySelectorAll<HTMLElement>(`.cell.col-${key}`);
    for (const cell of cells) {
      const text = cell.textContent?.trim();
      if (!text) continue;
      const w = ctx.measureText(text).width + 20;
      if (w > maxW) maxW = w;
    }
    return clampWidth(key, maxW / scale);
  };
  const fitColumnWidth = (key: ColumnKey) => {
    settings.set({ columnWidths: { ...settings.columnWidths(), [key]: measureFitWidth(key) } });
  };
  const fitAllColumns = () => {
    const next = { ...settings.columnWidths() };
    for (const key of columns()) next[key] = measureFitWidth(key);
    settings.set({ columnWidths: next });
  };
  const headerMenu = (e: MouseEvent) => {
    e.preventDefault();
    const clicked = e.target instanceof Element ? (e.target.closest<HTMLElement>("[data-col]")?.dataset.col as ColumnKey | undefined) : undefined;
    const active = settings.fileColumns();
    const shown = new Set(active);
    const clickedIdx = clicked && OPTIONAL_COLUMNS.includes(clicked) ? active.indexOf(clicked) : -1;
    const clickedLabel = clicked && OPTIONAL_COLUMNS.includes(clicked) ? columnDef(clicked).label : "";
    ui.openMenu(e.clientX, e.clientY, [
      ...allColumnsInOrder(active).map((key) => ({
        label: `${shown.has(key) ? "✓ " : "    "}${columnDef(key).label}`,
        run: () => settings.set({ fileColumns: toggleColumn(settings.fileColumns(), key) }),
      })),
      ...(clicked && clickedIdx >= 0
        ? [
            "separator" as const,
            {
              label: `Move "${clickedLabel}" left`,
              disabled: clickedIdx <= 0,
              run: () => settings.set({ fileColumns: stepColumn(settings.fileColumns(), clicked, -1) }),
            },
            {
              label: `Move "${clickedLabel}" right`,
              disabled: clickedIdx >= active.length - 1,
              run: () => settings.set({ fileColumns: stepColumn(settings.fileColumns(), clicked, 1) }),
            },
            { label: `Size "${clickedLabel}" to fit`, run: () => fitColumnWidth(clicked) },
          ]
        : []),
      "separator" as const,
      { label: "Size all columns to fit", run: fitAllColumns },
      { label: "Customize columns…", run: () => ui.setColumnsOpen(true) },
      { label: "Reset columns", run: () => settings.set({ fileColumns: [...DEFAULT_COLUMNS], columnWidths: {} }) },
    ]);
  };

  onMount(() => {
    const ro = new ResizeObserver(() => {
      batch(() => {
        setPaneWidth(scroller.clientWidth);
        setHeight(scroller.clientHeight);
      });
    });
    ro.observe(scroller);
    onCleanup(() => ro.disconnect());
    scroller.scrollTop = scrollMemory.get(tab()) ?? 0;
    setScrollTop(scroller.scrollTop);
    props.onReady({ ensureVisible, pageRows: () => Math.floor(scroller.clientHeight / rowHeight()) });
  });

  // A new folder starts at the top; selections made by a load scroll into view.
  createEffect(on(() => tab().listing().path, () => {
    scroller.scrollTop = 0;
    setScrollTop(0);
  }, { defer: true }));
  createEffect(on(() => tab().selection(), () => queueMicrotask(() => ensureVisible(tab().focus())), { defer: true }));

  const onScroll = () => {
    setScrollTop(scroller.scrollTop);
    scrollMemory.set(tab(), scroller.scrollTop);
    ui.closeMenu();
  };

  const clickRow = (e: MouseEvent, pos: number) => {
    if (e.button !== 0) return;
    const t = tab();
    const r = selectAt(view(), t.selection(), t.anchor(), pos, { ctrl: e.ctrlKey, shift: e.shiftKey });
    t.setSelection(r.selection);
    t.setAnchor(r.anchor);
    t.setFocus(pos);
  };

  const contextRow = (e: MouseEvent, pos: number | null) => contextMenu(tab(), e, pos);

  // Drag a box from empty space or from any column but the name to select rows.
  const marquee = createMarquee({
    scroller: () => scroller,
    tab,
    positionsFor: (_x1, y1, _x2, y2) => {
      const band = rowsInBand(view().length, rowHeight(), y1, y2);
      return band ? Array.from({ length: band[1] - band[0] + 1 }, (_, i) => band[0] + i) : [];
    },
  });

  // ----- drag and drop -----
  const dragStart = (e: DragEvent, pos: number) => {
    cancelPendingPress();
    const t = tab();
    if (!t.selection().has(view()[pos])) {
      t.setSelection(new Set([view()[pos]]));
      t.setFocus(pos);
    }
    dragging = t.selectedPaths();
    draggingArchive = t.archive();
    dragState.paths = dragging;
    dragState.archive = draggingArchive;
    dragState.dirs = !t.archive() ? [...t.selection()].filter((i) => isDir(t.listing(), i)).map((i) => t.pathOf(i)) : [];
    dragState.allDirs = !t.archive() && [...t.selection()].every((i) => isDir(t.listing(), i));
    e.dataTransfer!.setData(DRAG_MIME, JSON.stringify(dragging));
    e.dataTransfer!.effectAllowed = "copyMove";
    startTabGhost(e, t, view()[pos]);
    // Real files can leave the app: hand the drag to Windows, so Explorer, browsers and chat apps get the files.
    if (!draggingArchive) {
      e.preventDefault();
      void A.dragOut(dragging);
    }
  };
  const destFor = (target: number | "list") => (target === "list" ? tab().path() : tab().pathOf(view()[target]));
  const dragOver = (e: DragEvent, target: number | "list") => {
    if (!carriesPaths(e.dataTransfer)) {
      // Something from outside the app (a picture dragged from a web page, files from another program): save it here.
      if (!isExternalDrag(e.dataTransfer) || tab().archive()) return;
      if (target !== "list" && !isDir(tab().listing(), view()[target])) target = "list";
      cancelSpring();
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = "copy";
      setDropCopy(true);
      setDropTarget(target);
      return;
    }
    if (target !== "list" && !isDir(tab().listing(), view()[target])) target = "list";
    const dest = destFor(target);
    // Resting on a folder opens it, so the drop can go deeper.
    if (target === "list" || tab().archive()) cancelSpring();
    else springLoad(`row:${dest}`, () => void tab().navigate(dest));
    if (dragging.some((p) => p.toLowerCase() === dest.toLowerCase())) return; // onto itself
    // Already in this folder: nothing to move (Ctrl still makes a copy).
    if (!e.ctrlKey && !draggingArchive && A.alreadyIn(dragging, dest)) {
      setDropTarget(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = e.ctrlKey || dragging.some((s) => !sameVolume(s, dest)) ? "copy" : "move";
    setDropCopy(e.dataTransfer.dropEffect === "copy");
    setDropTarget(target);
  };
  const drop = (e: DragEvent) => {
    cancelSpring();
    const target = dropTarget();
    setDropTarget(null);
    if (target === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (!carriesPaths(e.dataTransfer)) {
      if (e.dataTransfer && isExternalDrag(e.dataTransfer)) void A.dropExternal(tab(), destFor(target), readDrop(e.dataTransfer));
      return;
    }
    let paths: string[] = [];
    try {
      const parsed: unknown = JSON.parse(dragRaw(e.dataTransfer) || "[]");
      if (Array.isArray(parsed)) paths = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      return;
    }
    A.dropPaths(paths, destFor(target), e.ctrlKey, draggingArchive, !!tab().archive());
  };

  return (
    <div
      class="filelist"
      classList={{ active: props.active }}
      style={{ "--cols": gridTemplate(columns(), widths()) }}
      role="grid"
      tabIndex={0}
      aria-label={baseName(tab().path()) || tab().path()}
      aria-multiselectable="true"
      aria-rowcount={view().length + 1}
      aria-activedescendant={view().length ? rowId(tab().focus()) : undefined}
    >
      <div
        ref={headEl}
        class="filelist-head"
        role="row"
        onContextMenu={headerMenu}
        onClick={(e) => {
          if (suppressHeadClick) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        <HeadButton label="Name" sortKey="name" tab={tab()} />
        <For each={columns()}>
          {(key) => {
            const def = columnDef(key);
            return (
              <div
                class={`col-head-wrap col-${key}`}
                data-col={key}
                classList={{
                  dragging: dragCol() === key,
                  "drop-before": dropCol()?.key === key && dropCol()?.place === "before" && dragCol() !== key,
                  "drop-after": dropCol()?.key === key && dropCol()?.place === "after" && dragCol() !== key,
                }}
                onPointerDown={(e) => startReorder(e, key)}
              >
                <span class="col-resizer" title="Drag to resize. Double-click to reset" onPointerDown={(e) => startResize(e, key)} onDblClick={() => resetWidth(key)} />
                <Show when={def.sort} fallback={<div class="col-head" role="columnheader" classList={{ end: def.align === "end" }}>{def.label}</div>}>
                  <HeadButton label={def.label} sortKey={def.sort!} tab={tab()} end={def.align === "end"} canSort={() => !suppressHeadClick} />
                </Show>
              </div>
            );
          }}
        </For>
      </div>
      <div
        ref={scroller}
        class="filelist-body"
        classList={{ "drop-list": dropTarget() === "list" }}
        role="rowgroup"
        onScroll={onScroll}
        onWheel={(e) => {
          // Ctrl + wheel zooms through the views, like Explorer.
          if (!e.ctrlKey) return;
          e.preventDefault();
          A.zoomView(tab(), e.deltaY < 0 ? 1 : -1);
        }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains("rows")) {
            if (!e.ctrlKey && !e.shiftKey) tab().setSelection(new Set<number>());
            if (e.button === 0) {
              e.preventDefault();
              marquee.start(e);
            }
          }
        }}
        onContextMenu={(e) => contextRow(e, null)}
        onDragOver={(e) => dragOver(e, "list")}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null);
        }}
        onDrop={drop}
      >
        <div class="rows" style={{ height: `${view().length * rowHeight()}px` }}>
          <Show when={marquee.box()}>
            {(b) => <div class="marquee" style={{ left: `${b().left}px`, top: `${b().top}px`, width: `${b().width}px`, height: `${b().height}px` }} />}
          </Show>
          <Index each={slots()}>
            {(slot) => {
              const pos = () => first() + slot();
              const entry = () => view()[pos()];
              const l = () => tab().listing();
              const dir = () => isDir(l(), entry());
              const name = () => l().names[entry()];
              return (
                <Show when={entry() !== undefined}>
                  <div
                    class="row"
                    role="row"
                    data-item
                    id={rowId(pos())}
                    aria-rowindex={pos() + 2}
                    aria-selected={tab().selection().has(entry())}
                    draggable={tab().renaming() !== entry()}
                    style={{ transform: `translateY(${pos() * rowHeight()}px)`, "--arrive-i": arrivals.arrivalOf(tab().pathOf(entry())) ?? 0 }}
                    classList={{
                      arriving: arrivals.arrivalOf(tab().pathOf(entry())) !== null,
                      leaving: arrivals.isLeaving(tab().pathOf(entry())),
                      selected: tab().selection().has(entry()),
                      focused: props.active && tab().focus() === pos(),
                      dim: isHidden(l(), entry()) || ops.isCut(tab().pathOf(entry())),
                      cut: ops.isCut(tab().pathOf(entry())),
                      "drop-row": dropTarget() === pos(),
                      spring: dir() && springTarget() === `row:${tab().pathOf(entry())}`,
                      "group-start": pos() > 0 && tab().groupStarts().has(pos()),
                      [`cmp-${compare.statusOf(tab())?.get(baseOf(name()).toLowerCase()) ?? "none"}`]: !!compare.statusOf(tab()),
                    }}
                    onMouseDown={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        return A.openEntryInTab(tab(), entry(), !e.shiftKey);
                      }
                      // Dragging from the name moves files; from anywhere else it draws a selection box.
                      const onName = (e.target as HTMLElement).closest(".cell.name, input");
                      {
                        const onNameText = !!(e.target as HTMLElement).closest(".cell.name .label");
                        const slow = e.button === 0 && onNameText && !e.ctrlKey && !e.shiftKey && tab().selection().size === 1 && tab().selection().has(entry());
                        // Pressing the name of a selected item keeps the whole selection, so it can all be dragged.
                        if (e.button === 0 && onName && keepsSelectionOnPress(tab().selection(), entry(), { ctrl: e.ctrlKey, shift: e.shiftKey })) {
                          const [p, ent] = [pos(), entry()];
                          clickOnRelease(() => view()[p] === ent && clickRow(e, p));
                        } else clickRow(e, pos());
                        if (slow) A.slowClickRename(tab(), entry());
                        else A.cancelSlowRename();
                      }
                      if (e.button === 0 && !onName && !e.shiftKey) {
                        e.preventDefault();
                        marquee.start(e);
                      }
                    }}
                    onDblClick={(e) => (A.cancelSlowRename(), e.ctrlKey ? A.openEntryInTab(tab(), entry(), !e.shiftKey) : A.openEntry(tab(), entry()))}
                    onContextMenu={(e) => {
                      e.stopPropagation();
                      contextRow(e, pos());
                    }}
                    onDragStart={(e) => dragStart(e, pos())}
                    onDragOver={(e) => dragOver(e, pos())}
                    onDragEnd={() => {
                      dragging = [];
                      dragState.dirs = [];
                      cancelSpring();
                      setDropTarget(null);
                    }}
                  >
                    <div role="gridcell" class="cell name">
                      <RowIcon path={tab().pathOf(entry())} name={baseOf(name())} isDir={dir()} virtual={!!tab().archive()} link={(l().attrs[entry()] & ATTR_REPARSE) !== 0} />
                      <Show when={tab().renaming() === entry()} fallback={<><NameLabel name={name()} dir={isDir(l(), entry())} /><GitBadge tab={tab()} name={name()} /><CloudBadge attrs={l().attrs[entry()]} /><TagMarks tags={dirTags()?.get(baseOf(name()).toLowerCase())} /><Show when={tab().groupStarts().get(pos())}>{(g) => <span class="group-chip" title={`${g().count} in this group`}>{g().label} · {g().count.toLocaleString()}</span>}</Show></>}>
                        <RenameInput name={baseOf(name())} isDir={dir()} onDone={(v, move) => (v === null ? tab().setRenaming(null) : move ? void A.commitRenameAndMove(tab(), entry(), v, move) : void A.commitRename(tab(), entry(), v))} />
                      </Show>
                    </div>
                    <For each={columns()}>
                      {(key) => (
                        <Switch>
                          <Match when={key === "modified"}>
                            <div role="gridcell" class="cell muted col-modified">{formatDate(l().mtimes[entry()])}</div>
                          </Match>
                          <Match when={key === "type"}>
                            <div role="gridcell" class="cell muted col-type">{typeLabel(baseOf(name()), dir())}</div>
                          </Match>
                          <Match when={key === "size"}>
                            <SizeCell tab={tab()} entry={entry()} name={name()} dir={dir()} />
                          </Match>
                          <Match when={key === "extension"}>
                            <div role="gridcell" class="cell muted col-extension">{dir() ? "" : extensionOf(name())}</div>
                          </Match>
                          <Match when={key === "attributes"}>
                            <div role="gridcell" class="cell muted col-attributes num">{attributeLetters(l().attrs[entry()])}</div>
                          </Match>
                          <Match when={key === "commit"}>
                            <CommitCell tab={tab()} name={name()} />
                          </Match>
                        </Switch>
                      )}
                    </For>
                  </div>
                </Show>
              );
            }}
          </Index>
        </div>
        <Show when={showGhost()}>
          <div class="row ghost-row" aria-hidden="true">
            <div role="gridcell" class="cell name">
              <Show
                when={ghostItems().length === 1}
                fallback={
                  <>
                    <FileGlyph category="folder" size={18} />
                    <span class="label">{ghostItems().length} items</span>
                  </>
                }
              >
                <RowIcon path={ghostItems()[0]} name={baseName(ghostItems()[0])} isDir={dragState.dirs.includes(ghostItems()[0])} virtual={false} link={false} />
                <span class="label">{baseName(ghostItems()[0])}</span>
              </Show>
            </div>
            <div role="gridcell" class="cell muted col-modified" />
            <div role="gridcell" class="cell muted col-type">{dropCopy() ? "Copy here" : "Move here"}</div>
            <div role="gridcell" class="cell muted" />
          </div>
        </Show>
        <ListState tab={tab()} />
      </div>
    </div>
  );
}

/** Where the last context menu opened, so a follow-up menu can open in the same place. */
let menuX = 0;
let menuY = 0;

/** Opens the curated context menu for a position (null: the background). */
export function contextMenu(t: TabModel, e: MouseEvent, pos: number | null) {
  e.preventDefault();
  const v = t.view();
  if (pos !== null && !t.selection().has(v[pos])) {
    t.setSelection(new Set([v[pos]]));
    t.setAnchor(pos);
    t.setFocus(pos);
  }
  if (pos === null) t.setSelection(new Set<number>());
  menuX = e.clientX;
  menuY = e.clientY;
  ui.openMenu(e.clientX, e.clientY, menuFor(t, pos !== null));
}

let scratchTab: TabModel | null = null;

/**
 * The full folder menu (the one a folder gets in the file list) for a folder somewhere else, such as the sidebar.
 * It is built from a hidden listing of the folder's parent with the folder selected. "Open" and "Paste" are pointed
 * at the folder itself. Null for a drive root or when the parent can't be listed.
 */
export async function folderMenuEntries(path: string, x: number, y: number, open: () => void): Promise<MenuEntry[] | null> {
  const parent = parentPath(path);
  if (!parent) return null;
  scratchTab?.close();
  scratchTab = createTab(parent, { ephemeral: true });
  const tab = scratchTab;
  try {
    await tab.navigate(parent, [baseName(path)]);
    const picked = A.singleFolderPath(tab);
    if (!picked || !samePath(picked, path)) {
      tab.close();
      if (scratchTab === tab) scratchTab = null;
      return null;
    }
    menuX = x;
    menuY = y;
    return menuFor(tab, true).map((e) => {
      if (e === "separator") return e;
      if (e.label === "Open") return { ...e, run: open };
      if (e.label === "Paste") return { ...e, run: () => ops.paste(path) };
      return e;
    });
  } catch {
    tab.close();
    if (scratchTab === tab) scratchTab = null;
    return null;
  }
}

const SKELETON_WIDTHS = [34, 52, 28, 44, 38, 56, 30, 48, 36, 42];

export function ListState(props: { tab: TabModel }) {
  const s = () => props.tab.status();
  const empty = () => props.tab.view().length === 0;
  const search = () => props.tab.search();
  const filter = () => props.tab.filter();
  const searchSubfolders = () => {
    const q = props.tab.filter();
    props.tab.setFilter("");
    void props.tab.runSearch(q);
  };
  return (
    <>
    <Show when={empty() && s().loading && !s().error}>
      <div class="skel" aria-hidden="true">
        <For each={SKELETON_WIDTHS}>
          {(w) => (
            <div class="skel-row" style={{ "--w": `${w}%` }}>
              <span />
              <span />
            </div>
          )}
        </For>
      </div>
    </Show>
    <Show when={empty() && !(s().loading && !s().error)}>
      <div class="list-state empty-state">
        <Show
          when={s().error}
          fallback={
            <Show
              when={search()}
              fallback={
                <Show
                  when={filter()}
                  fallback={
                    <>
                      <MaterialIcon name="folder_open" size={44} class="empty-icon" />
                      <strong>This folder is empty</strong>
                      <span class="muted small">{keybindings.keyOf("file.newFolder") ? `Drop files here, or press ${keybindings.keyOf("file.newFolder")} for a new folder` : "Drop files here to add them"}</span>
                    </>
                  }
                >
                  <MaterialIcon name="search_off" size={44} class="empty-icon" />
                  <strong>No items match the filter</strong>
                  <span class="muted small">Clear the filter with Esc, or search in subfolders</span>
                  <span class="empty-actions">
                    <button class="btn" onClick={() => props.tab.setFilter("")}>Clear filter</button>
                    <button class="btn" onClick={searchSubfolders}>Search in subfolders{keybindings.keyParen("search.tree")}</button>
                  </span>
                </Show>
              }
            >
              {(sr) => (
                <>
                  <MaterialIcon name="search_off" size={44} class="empty-icon" />
                  <strong>{sr().error ? "Search query isn't valid" : "No items match the search"}</strong>
                  <span class="muted small">{sr().error ?? "Clear the search or press Esc to return to this folder"}</span>
                  <span class="empty-actions">
                    <button class="btn" onClick={() => props.tab.exitSearch()}>Clear search</button>
                  </span>
                </>
              )}
            </Show>
          }
        >
          {(() => {
            const text = s().error ?? "";
            const denied = /denied|not permitted|privilege|os error 5\b/i.test(text);
            const missing = /not found|cannot find|no such|does not exist|os error [23]\b/i.test(text);
            return (
              <>
                <MaterialIcon name={denied ? "lock" : missing ? "folder_off" : "error"} size={44} class="empty-icon" />
                <strong>{denied ? "You don't have access to this folder" : missing ? "This folder isn't there anymore" : "Couldn't open this folder"}</strong>
                <span class="error-text small">{text}</span>
                <span class="empty-actions">
                  <button class="btn" onClick={() => void props.tab.refresh()}>Try again</button>
                  <Show when={missing || denied}>
                    <button class="btn" onClick={() => props.tab.up()}>Go up</button>
                  </Show>
                </span>
              </>
            );
          })()}
        </Show>
      </div>
    </Show>
    </>
  );
}

/** "Extract here" and "Extract to <name>\\" when archive files are selected. */
function archiveEntries(tab: TabModel): MenuEntry[] {
  const archives = A.selectedArchives(tab);
  if (archives.length === 0 || archives.length !== tab.selection().size) return [];
  const folder = archives.length === 1 ? `Extract to "${A.archiveStem(archives[0])}\\"` : "Extract each to its own folder";
  return [
    { label: "Extract here", run: () => void A.extractArchives(archives, "here") },
    { label: folder, run: () => void A.extractArchives(archives, "folder") },
  ];
}

/** "Open in new tab" when exactly one folder (or archive) is selected. */
function openInTabEntry(tab: TabModel): MenuEntry[] {
  const picked = [...tab.selection()];
  if (picked.length !== 1) return [];
  const l = tab.listing();
  if (!isDir(l, picked[0]) && !A.ARCHIVE_NAME.test(l.names[picked[0]])) return [];
  return [{ label: "Open in new tab", shortcut: "Middle-click", run: () => A.openEntryInTab(tab, picked[0], false) }];
}

/** "Run", "Install", "Run as administrator", "Open with…" and "Open in editor" for a single file outside archives. */
function fileOpenEntries(tab: TabModel): MenuEntry[] {
  const picked = [...tab.selection()];
  if (picked.length !== 1 || tab.archive() || isDir(tab.listing(), picked[0])) return [];
  const name = tab.listing().names[picked[0]];
  return [
    ...(A.RUNNABLE.test(name) ? [{ label: "Run", run: () => A.runSelected(tab) }] : []),
    ...(A.INSTALLABLE.test(name) ? [{ label: "Install", run: () => A.installSelected(tab) }] : []),
    ...(A.ADMIN_RUNNABLE.test(name) ? [{ label: "Run as administrator", run: () => A.runSelectedAsAdmin(tab) }] : []),
    { label: "Open with…", run: () => A.openWithDialog(tab) },
    { label: "Open in editor", shortcut: keybindings.keyOf("file.edit") || undefined, run: () => A.editSelection(tab) },
  ];
}

/** "Open in editor" and "Open terminal here" for a folder (the selected one, or the current one). */
function folderToolEntries(tab: TabModel, explicit?: string): MenuEntry[] {
  const path = explicit ?? A.singleFolderPath(tab);
  if (!path || tab.archive()) return [];
  return [
    { label: "Open folder in editor", run: () => void A.openFolderInEditor(path) },
    { label: "Open terminal here", run: () => A.openTerminalAt(path) },
  ];
}

/** "Resize or convert…" when the selection holds at least one picture. */
function imageToolEntries(tab: TabModel): MenuEntry[] {
  if (tab.archive()) return [];
  return A.targets(tab).some((p) => /\.(jpe?g|png|gif|bmp|webp)$/i.test(p)) ? [{ label: "Resize or convert pictures…", run: () => A.openImageTools(tab) }] : [];
}

/** "Pin to sidebar" when exactly one folder is selected. */
function pinEntry(tab: TabModel): MenuEntry[] {
  const picked = [...tab.selection()];
  if (picked.length !== 1 || !isDir(tab.listing(), picked[0])) return [];
  const path = tab.pathOf(picked[0]);
  return [{ label: isPinned(sidebar.pins(), path) ? "Unpin from sidebar" : "Pin to sidebar", run: () => sidebar.togglePin(path) }];
}

/** "Change icon…" for a single selected folder, plus a way back to the default. */
function folderIconEntries(tab: TabModel): MenuEntry[] {
  const path = A.singleFolderPath(tab);
  if (!path) return [];
  return [
    // A folder with its own icon says which one, next to the entry that changes it.
    { label: "Change icon…", shortcut: folderIcons.describe(path), run: () => ui.setEmojiTarget(path) },
    ...(folderIcons.has(path) ? [{ label: "Reset icon", shortcut: "Default", run: () => folderIcons.set(path, null) }] : []),
  ];
}

function menuFor(tab: TabModel, onItems: boolean): MenuEntry[] {
  const hasClip = ops.canPaste();
  const single = tab.selection().size === 1;
  const items: MenuEntry[] = onItems
    ? [
        // Open & launch
        { label: "Open", shortcut: "Enter", run: () => A.openSelection(tab) },
        ...openInTabEntry(tab),
        ...fileOpenEntries(tab),
        ...folderToolEntries(tab),
        "separator",
        // Clipboard
        { label: "Cut", shortcut: keybindings.keyOf("file.cut") || undefined, run: () => A.copySelection(tab, "cut") },
        { label: "Copy", shortcut: keybindings.keyOf("file.copy") || undefined, run: () => A.copySelection(tab, "copy") },
        { label: "Paste", shortcut: keybindings.keyOf("file.paste") || undefined, disabled: !hasClip, run: () => A.pasteInto(tab) },
        "separator",
        // Rename & paths
        { label: "Rename", shortcut: "F2", disabled: !single, run: () => A.startRename(tab) },
        { label: "Batch rename…", disabled: tab.selection().size < 2, run: () => A.openBatchRename(tab) },
        { label: "Copy path", shortcut: keybindings.keyOf("file.copyPath") || undefined, run: () => void A.copyPaths(tab) },
        { label: "Copy as…", run: () => A.openCopyAsMenu(tab, menuX, menuY) },
        "separator",
        // Transfer & archive
        { label: "Add to shelf", shortcut: keybindings.keyOf("shelf.add") || undefined, run: () => A.addToShelf(tab) },
        ...(A.otherPaneTab() ? [{ label: "Copy to the other pane", shortcut: keybindings.keyOf("pane.copyToOther") || undefined, run: () => A.sendToOtherPane(tab, "copy") }, { label: "Move to the other pane", run: () => A.sendToOtherPane(tab, "move") }] : []),
        { label: "Copy to…", run: () => void A.transferToPicked(tab, "copy") },
        ...(tab.archive() ? [] : [{ label: "Move to…", run: () => void A.transferToPicked(tab, "move") }]),
        ...(tab.archive() ? [{ label: "Extract next to the archive", run: () => A.extractHere(tab) }] : [...archiveEntries(tab), { label: "Compress to…", run: () => A.openCompressMenu(tab, menuX, menuY) }]),
        "separator",
        // Organize & customize
        ...imageToolEntries(tab),
        ...(tab.archive() ? [] : [{ label: "Tags…", shortcut: keybindings.keyOf("file.tags") || undefined, run: () => A.editTags(tab) }]),
        ...pinEntry(tab),
        ...folderIconEntries(tab),
        ...(tab.archive() ? [] : [{ label: "Actions…", run: () => A.openActionsMenu(tab, menuX, menuY) }]),
        ...cloudEntries(tab),
        "separator",
        // Git
        ...gitEntries(tab),
        "separator",
        // Inspect & system
        { label: "Show in Explorer", run: () => A.reveal(tab) },
        { label: "What is locking this?", run: () => A.whoLocks(tab) },
        { label: "Properties", shortcut: "Alt+Enter", run: () => A.showProperties(tab) },
        { label: "More options (Windows menu)", shortcut: "Shift+F10", run: () => A.nativeContextMenu(tab) },
        "separator",
        // Destructive
        { label: "Delete", shortcut: "Del", run: () => A.deleteSelection(tab, false) },
        { label: "Delete permanently", shortcut: "Shift+Del", danger: true, run: () => A.deleteSelection(tab, true) },
      ]
    : [
        // Clipboard
        { label: "Paste", shortcut: keybindings.keyOf("file.paste") || undefined, disabled: !hasClip, run: () => A.pasteInto(tab) },
        { label: "Paste as link…", disabled: !(ops.clip()?.paths.length && !ops.clip()?.archive), run: () => A.openPasteAsLinkMenu(tab, menuX, menuY) },
        "separator",
        // Create
        { label: "New folder", shortcut: keybindings.keyOf("file.newFolder") || undefined, run: () => void A.newFolder(tab) },
        { label: "New text file", shortcut: keybindings.keyOf("file.newFile") || undefined, run: () => void A.newFile(tab) },
        { label: "New file from template…", run: () => void A.openNewFileMenu(tab, menuX, menuY) },
        "separator",
        // View & compare
        { label: "Refresh", shortcut: "F5", run: () => void tab.refresh() },
        { label: tab.groupBy() === "none" ? "Group by…" : `Grouped by ${tab.groupBy()}…`, run: () => A.openGroupMenu(tab, menuX, menuY) },
        { label: tab.sizesLive() ? "Hide folder sizes" : "Calculate folder sizes", shortcut: keybindings.keyOf("view.sizes") || undefined, run: () => (tab.sizesLive() ? tab.clearSizes() : tab.computeSizes()) },
        ...(A.otherPaneTab() ? [{ label: compare.active() ? "Stop comparing" : "Compare with the other pane", run: A.toggleCompare }, ...(compare.statusOf(tab) ? [{ label: "Select differences", run: () => A.selectDifferences(tab) }] : [])] : []),
        "separator",
        // Tools
        ...(tab.archive() ? [] : [{ label: "Find duplicate files…", run: () => ui.setDuplicatesRoot(tab.path()) }, { label: "Clean up…", run: () => ui.setCleanupRoot(tab.path()) }]),
        ...(tab.search() ? [{ label: "Save this search…", run: () => A.saveSearch(tab) }] : []),
        "separator",
        // Folder & system
        { label: isPinned(sidebar.pins(), tab.path()) ? "Unpin folder from sidebar" : "Pin folder to sidebar", run: () => sidebar.togglePin(tab.path()) },
        { label: "Copy folder path", run: () => void A.copyPaths(tab, [tab.path()]) },
        { label: "Open in Explorer", run: () => A.reveal(tab, tab.path()) },
        ...folderToolEntries(tab, tab.path()),
      ];
  return items;
}

/** A plain name, or for search results the name plus its folder, dimmed. */
function NameLabel(props: { name: string; dir: boolean }) {
  return (
    <span class="label">
      {settings.showExtensions() ? baseOf(props.name) : withoutExtension(baseOf(props.name), props.dir)}
      <Show when={dirOf(props.name)}>{(d) => <span class="label-dir">{d()}</span>}</Show>
    </span>
  );
}

/** The Windows shell icon for this type, with a drawn glyph until it loads. */
function RowIcon(props: { path: string; name: string; isDir: boolean; virtual: boolean; link: boolean }) {
  // Types Octopolis knows get its own icon; the rest use the Windows icon for their type.
  const own = () => !props.isDir && fileIconSpec(props.name) !== null;
  const borrowed = () => (props.isDir && !props.virtual ? folderIcons.source(props.path) : undefined);
  const url = () => (props.virtual || own() ? null : borrowed() ? iconFor(borrowed()!, props.name, true, true)() : iconFor(props.path, props.name, props.isDir)());
  const emoji = () => (props.isDir && !props.virtual ? folderIcons.get(props.path) : undefined);
  return (
    <Show when={!emoji()} fallback={<FolderEmoji emoji={emoji()!} size={16} class="row-icon" />}>
      <Show when={url()} fallback={<FileIcon name={props.name} isDir={props.isDir} link={props.link} />}>
        {(u) => <img class="row-icon" src={u()} alt="" width="16" height="16" />}
      </Show>
    </Show>
  );
}

/** File size, or a folder's computed size with a proportional bar. */
function SizeCell(props: { tab: TabModel; entry: number; name: string; dir: boolean }) {
  const known = () => (props.dir ? props.tab.dirSizes()?.get(props.name.toLowerCase()) : undefined);
  // A folder's size is being worked out (no number yet) or rechecked (a remembered number not yet confirmed).
  const scanning = () => props.dir && props.tab.sizesLive() && (known() === undefined || props.tab.dirSizeStale(props.name));
  return (
    <div role="gridcell" class="cell end muted num size-cell" aria-busy={scanning()}>
      <Show when={known() !== undefined}>
        <span class="size-bar" style={{ width: `${(known()! / props.tab.dirSizeMax()) * 100}%` }} />
      </Show>
      <Show when={scanning()}>
        <MaterialIcon name="search" size={13} class="size-scan" />
      </Show>
      <span class="size-text" classList={{ stale: props.dir && props.tab.dirSizeStale(props.name) }}>{props.dir ? (known() === undefined ? "" : formatSize(known()!)) : formatSize(props.tab.listing().sizes[props.entry])}</span>
    </div>
  );
}

const CLOUD_BADGES = {
  online: { glyph: "E753", title: "Online only: downloads when you open it" },
  pinned: { glyph: "E73E", title: "Always kept on this device" },
  local: { glyph: "E930", title: "On this device; can be freed to save space" },
} as const;

function CloudBadge(props: { attrs: number }) {
  const state = () => cloudState(props.attrs);
  return (
    <Show when={state()}>
      {(s) => (
        <span class={`cloud cloud-${s()}`} title={CLOUD_BADGES[s()].title} aria-label={CLOUD_BADGES[s()].title}>
          <Glyph code={CLOUD_BADGES[s()].glyph} size={11} />
        </span>
      )}
    </Show>
  );
}

/** Stage / Unstage / Discard when the selection has Git changes. */
function gitEntries(tab: TabModel): MenuEntry[] {
  const g = tab.git();
  if (!g || tab.search()) return [];
  const l = tab.listing();
  const states = [...tab.selection()].map((e) => g.children[l.names[e].toLowerCase()]).filter(Boolean);
  if (!states.length) return [];
  const changed = states.some((s) => s === "M" || s === "U" || s === "D" || s === "C");
  const staged = states.includes("S");
  const tracked = states.some((s) => s === "M" || s === "S" || s === "D");
  return [
    ...(changed ? [{ label: "Stage", run: () => A.gitAct(tab, "stage") }] : []),
    ...(staged ? [{ label: "Unstage", run: () => A.gitAct(tab, "unstage") }] : []),
    ...(tracked ? [{ label: "Discard changes…", danger: true, run: () => A.gitAct(tab, "discard") }] : []),
  ];
}

/** OneDrive actions when the selection contains synced files. */
function cloudEntries(tab: TabModel): MenuEntry[] {
  const l = tab.listing();
  if (tab.archive() || ![...tab.selection()].some((e) => cloudState(l.attrs[e]) !== null)) return [];
  return [
    { label: "Always keep on this device", run: () => void A.setCloudKeep(tab, true) },
    { label: "Free up space", run: () => void A.setCloudKeep(tab, false) },
  ];
}

const GIT_TITLES: Record<string, string> = { S: "Staged", M: "Modified", U: "Untracked", D: "Deleted", C: "Conflict", I: "Ignored" };

function GitBadge(props: { tab: TabModel; name: string }) {
  const status = () => props.tab.git()?.children[props.name.toLowerCase()];
  return (
    <Show when={status()}>
      {(s) => <span class={`git git-${s()}`} title={GIT_TITLES[s()]}>{s()}</span>}
    </Show>
  );
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

function ago(ms: number): string {
  const days = (ms - Date.now()) / 86_400_000;
  if (days > -1) return relative.format(Math.round(days * 24), "hour");
  if (days > -30) return relative.format(Math.round(days), "day");
  if (days > -365) return relative.format(Math.round(days / 30), "month");
  return relative.format(Math.round(days / 365), "year");
}

function CommitCell(props: { tab: TabModel; name: string }) {
  const c = () => props.tab.commits()?.[props.name.toLowerCase()];
  return (
    <div role="gridcell" class="cell muted col-commit" data-tooltip={c()?.author} data-tooltip-truncated="">
      {c() ? `${ago(c()!.timeMs)} · ${c()!.author}` : ""}
    </div>
  );
}
