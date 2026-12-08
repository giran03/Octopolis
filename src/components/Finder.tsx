// The search bar at the top right of a pane, with a finder under it: as you type it suggests files and folders here
// and in every subfolder (from the search index, in a few milliseconds once it is built), completes filters
// (ext: type: dm: size: tag:), shows the rest of the likeliest name faintly (Tab takes it), and remembers what you open.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import * as A from "../actions";
import { applyCompletion, CHIPS, commonExtensions, completionsFor, FILTERS, finderScore, ghostFor, hasChip, isTightMatch, textOf, tokenAt, toggleChip } from "../lib/finderLogic";
import { formatDate, formatSize } from "../lib/format";
import { fuzzyMatch, fuzzyRank, type FuzzyMatch } from "../lib/fuzzy";
import { errorText, quickSearch, quickSearchDrives, type QuickResult } from "../lib/ipc";
import { isDir } from "../lib/listing";
import { ago } from "../lib/paletteLogic";
import { baseName, isDrivesPath, parentPath, samePath } from "../lib/paths";
import { finder } from "../state/finder";
import { keybindings } from "../state/keybindings";
import type { TabModel } from "../state/tab";
import { tags } from "../state/tags";
import { ui } from "../state/ui";
import { GridThumb } from "./Extras";
import { Highlight } from "./Highlight";
import { IconLayers, IconSearch, MaterialIcon, TypeIcon } from "./Icons";

const FILTER_DEBOUNCE_MS = 150;
/** Wait this long after a keystroke before asking the index (typing fast skips the queries in between). */
const ASK_DEBOUNCE_MS = 45;
/** Past this a reply is slow enough to say so; past INDEXING_MS it is surely waiting for the index to be built. */
const SLOW_MS = 350;
const INDEXING_MS = 1500;
/** Hits asked of the index; the best of them are re-ranked here. */
const ASK_LIMIT = 150;
const LOCAL_ROWS = 5;
/** The preview beside the list, and its picture. */
const PREVIEW_WIDTH = 200;
const PREVIEW_THUMB = 96;
const DEEP_ROWS = 12;
const RECENT_ROWS = 5;
/** While drives are still being indexed, ask again this often so their results join as each one is ready. */
const DRIVE_RETRY_MS = 1500;
/** Extensions offered for ext: besides the ones in this folder. */
const COMMON_EXTS = ["pdf", "docx", "xlsx", "pptx", "txt", "md", "jpg", "png", "mp4", "mp3", "zip", "exe", "json", "csv"];

let nextFinder = 0;

interface Row {
  readonly key: string;
  readonly group: string;
  readonly label: string;
  readonly positions?: readonly number[];
  /** Muted text after the label: the folder an item is in. */
  readonly sub?: string;
  readonly icon: () => JSX.Element;
  readonly hint?: string;
  /** The item's path, for rows that stand for a file or folder. */
  readonly path?: string;
  /** Tab or Enter puts this in the box instead of opening anything. */
  readonly complete?: string;
  readonly reveal?: () => void;
  readonly props?: () => void;
  readonly forget?: () => void;
  readonly run: () => void;
  /** What the preview beside the list shows for a file or folder row. */
  readonly meta?: { readonly dir: boolean; readonly size?: number; readonly modified?: number };
}

const relativeDir = (root: string, path: string): string => {
  const dir = parentPath(path) ?? "";
  const r = root.replace(/[\\/]+$/, "");
  if (dir.toLowerCase() === r.toLowerCase()) return "";
  return dir.toLowerCase().startsWith(`${r.toLowerCase()}\\`) ? dir.slice(r.length + 1) : dir;
};

/** Filters this folder as you type, or (scope "subfolders") searches the whole tree below it, with the finder below. */
export function SearchBox(props: { tab: TabModel; ref: (el: HTMLInputElement) => void }) {
  const id = `finder-${++nextFinder}`;
  let input!: HTMLInputElement;
  let box!: HTMLDivElement;
  let list: HTMLDivElement | undefined;
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  let askTimer: ReturnType<typeof setTimeout> | undefined;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  onCleanup(() => {
    clearTimeout(filterTimer);
    clearTimeout(askTimer);
    clearTimeout(slowTimer);
    clearTimeout(retryTimer);
  });

  const tab = () => props.tab;
  const deep = () => tab().search() !== null;
  const value = () => (deep() ? tab().search()!.query : tab().filter());
  const root = () => tab().path();
  /** The index can only search real folders (not an archive or the drives page). */
  const indexable = () => !tab().archive() && !isDrivesPath(root());
  /** On the All Drives page the finder searches every local drive, each from its own index. */
  const allDrives = () => isDrivesPath(root());

  const [open, setOpen] = createSignal(false);
  const [hot, setHot] = createSignal(0);
  const [caret, setCaret] = createSignal(0);
  const [found, setFound] = createSignal<{
    readonly root: string;
    readonly query: string;
    readonly result: QuickResult;
    /** On All Drives: the drives searched, and those still being indexed. */
    readonly searched: readonly string[];
    readonly pending: readonly string[];
  } | null>(null);
  /** Bumped to ask again while drives are still being indexed. */
  const [retry, setRetry] = createSignal(0);
  const [busy, setBusy] = createSignal<"search" | "slow" | "index" | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [place, setPlace] = createSignal({ top: 0, right: 0, width: 520 });

  const setText = (v: string) => {
    if (!deep()) return tab().setFilter(v);
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => void tab().runSearch(v), FILTER_DEBOUNCE_MS);
  };

  const toggleScope = () => {
    if (deep()) tab().exitSearch();
    else {
      const q = tab().filter();
      tab().setFilter("");
      void tab().runSearch(q);
    }
  };

  const place_ = () => {
    const r = box.getBoundingClientRect();
    const width = Math.min(560, window.innerWidth - 24);
    setPlace({ top: r.bottom + 6, right: Math.max(12, window.innerWidth - r.right), width });
  };
  const show = () => {
    place_();
    setOpen(true);
  };
  const hide = () => setOpen(false);
  const onResize = () => open() && place_();
  window.addEventListener("resize", onResize);
  onCleanup(() => window.removeEventListener("resize", onResize));

  // ----- asking the index -----
  createEffect(
    on([open, value, root, deep, retry], ([isOpen, q, r, d]) => {
      clearTimeout(askTimer);
      clearTimeout(slowTimer);
      clearTimeout(retryTimer);
      const drives = allDrives();
      // One letter is a filter of this folder, not worth indexing a whole drive for.
      if (!isOpen || d || !(indexable() || drives) || q.trim().length < 2) {
        asked++;
        setBusy(null);
        setFailure(null);
        return;
      }
      const f = found();
      if (f && f.query === q && samePath(f.root, r) && f.pending.length === 0) return;
      const mine = ++asked;
      askTimer = setTimeout(() => {
        setBusy("search");
        slowTimer = setTimeout(() => {
          if (mine !== asked) return;
          setBusy("slow");
          // All Drives never waits for an index (drives still indexing are left out until ready).
          if (!drives) slowTimer = setTimeout(() => mine === asked && setBusy("index"), INDEXING_MS - SLOW_MS);
        }, SLOW_MS);
        const ask = drives
          ? quickSearchDrives(id, q, ASK_LIMIT).then((x) => ({
              result: { hits: x.hits, matched: x.matched, indexed: x.indexed, indexMs: null, elapsedMs: x.elapsedMs },
              searched: x.searched,
              pending: x.pending,
            }))
          : quickSearch(id, r, q, ASK_LIMIT).then((result) => ({ result, searched: [] as string[], pending: [] as string[] }));
        ask
          .then(
            (x) => {
              if (mine !== asked) return;
              setFound({ root: r, query: q, ...x });
              setFailure(null);
              if (x.pending.length) retryTimer = setTimeout(() => setRetry((n) => n + 1), DRIVE_RETRY_MS);
            },
            (e) => {
              const msg = errorText(e);
              if (mine === asked && msg !== "cancelled") setFailure(msg);
            },
          )
          .finally(() => {
            if (mine !== asked) return;
            clearTimeout(slowTimer);
            setBusy(null);
          });
      }, ASK_DEBOUNCE_MS);
    }),
  );

  // ----- what the rows do -----
  const finish = () => {
    hide();
    input.blur();
  };
  const remember = (path: string, dir: boolean) => {
    finder.rememberOpen(path, dir);
    if (value().trim()) finder.rememberQuery(value(), root());
  };
  const openPath = (path: string, dir: boolean) => {
    remember(path, dir);
    finish();
    if (!deep()) tab().setFilter("");
    if (dir) void tab().navigate(path);
    else A.openFromPath(tab(), path);
  };
  const revealPath = (path: string, dir: boolean) => {
    remember(path, dir);
    finish();
    if (!deep()) tab().setFilter("");
    const parent = parentPath(path);
    if (parent) void tab().navigate(parent, [baseName(path)]);
  };
  const properties = (path: string) => {
    finish();
    ui.setPropertiesPaths([path]);
  };
  const showAll = () => {
    const q = value().trim();
    if (!q || !indexable()) return;
    finder.rememberQuery(q, root());
    finish();
    if (!deep()) tab().setFilter("");
    void tab().runSearch(q);
  };
  const putText = (text: string, at = text.length) => {
    setText(text);
    input.value = text;
    input.setSelectionRange(at, at);
    setCaret(at);
    setHot(0);
    input.focus();
  };
  const complete = (insert: string) => {
    const next = applyCompletion(value(), tokenAt(value(), caret()), insert);
    putText(next.text, next.caret);
  };

  const pathRow = (path: string, dir: boolean, group: string, extra: Partial<Row> = {}): Row => ({
    key: `p:${path}`,
    group,
    label: baseName(path) || path,
    sub: relativeDir(root(), path),
    path,
    icon: () => <TypeIcon path={path} name={baseName(path)} isDir={dir} size={16} />,
    reveal: () => revealPath(path, dir),
    props: () => properties(path),
    run: () => openPath(path, dir),
    meta: { dir },
    ...extra,
  });

  const exts = createMemo(() => {
    const here = commonExtensions(tab().listing().names);
    return [...new Set([...here, ...COMMON_EXTS])];
  });
  const tagNames = createMemo(() => tags.all().map(([t]) => t));

  const rows = createMemo<Row[]>(() => {
    if (!open()) return [];
    const q = value();
    const out: Row[] = [];
    const word = tokenAt(q, caret()).text;
    for (const c of completionsFor(word, { exts: exts(), tags: tagNames() }).slice(0, 6)) {
      out.push({ key: `c:${c.insert}`, group: "Complete", label: c.label, hint: c.hint, icon: () => <MaterialIcon name="tune" size={16} />, complete: c.insert, run: () => complete(c.insert) });
    }

    if (!q.trim()) {
      finder.queriesFor(root()).slice(0, RECENT_ROWS).forEach((r) =>
        out.push({
          key: `q:${r}`,
          group: "Recent searches",
          label: r,
          icon: () => <MaterialIcon name="history" size={16} />,
          complete: r,
          forget: () => finder.forgetQuery(r),
          run: () => putText(r),
        }),
      );
      if ((indexable() || allDrives()) && !deep()) {
        const opened = allDrives() ? finder.opened() : finder.openedBelow(root());
        opened.slice(0, RECENT_ROWS).forEach((o) =>
          out.push(pathRow(o.path, o.dir, allDrives() ? "Recently opened" : "Opened from here", { hint: ago(o.last, Date.now()), forget: () => finder.forgetOpened(o.path) })),
        );
      }
      FILTERS.forEach((f) =>
        out.push({ key: `f:${f.key}`, group: "Filters", label: f.key, hint: `${f.hint} · ${f.example}`, icon: () => <MaterialIcon name="tune" size={16} />, complete: f.key, run: () => complete(f.key) }),
      );
      return out;
    }
    if (deep()) return out; // the results are in the list itself

    const text = textOf(q);
    const seen = new Set<string>();
    const t = tab();
    const l = t.listing();
    // In this folder: instant, from what is already listed (the drives page lists drives, not files).
    if (text && !allDrives()) {
      const idx = Array.from({ length: Math.min(l.count, 20_000) }, (_, i) => i);
      const tight = fuzzyRank(text, idx, (i) => l.names[i]).filter(({ match }) => isTightMatch(match.positions, text));
      for (const { item: i, match } of tight.slice(0, LOCAL_ROWS)) {
        const path = t.pathOf(i);
        seen.add(path.toLowerCase());
        out.push(pathRow(path, isDir(l, i), "In this folder", {
            positions: match.positions,
            hint: isDir(l, i) ? "Folder" : formatSize(Number(l.sizes[i])),
            meta: { dir: isDir(l, i), size: Number(l.sizes[i]), modified: l.mtimes[i] },
          }));
      }
    }
    // Below it: from the index, re-ranked by name fit, past use and depth.
    const f = found();
    if (f && samePath(f.root, root())) {
      const now = Date.now();
      const ranked = f.result.hits
        .filter((h) => !seen.has(h.path.toLowerCase()) && !samePath(h.path, root()))
        .map((h) => {
          const m = text ? fuzzyMatch(text, baseName(h.path)) : null;
          // Letters scattered through a long name sink below real matches (they still count in "Show all").
          const loose = text && (!m || !isTightMatch(m.positions, text)) ? 40 : 0;
          // On All Drives, depth counts from each item's own drive.
          const base = allDrives() ? h.path.slice(0, 3) : root();
          return { h, s: finderScore(h, text, base, finder.used(h.path, now)) - loose };
        })
        .sort((a, b) => b.s - a.s)
        .slice(0, DEEP_ROWS);
      for (const { h } of ranked) {
        const name = baseName(h.path);
        const m: FuzzyMatch | null = text ? fuzzyMatch(text, name) : null;
        out.push(pathRow(h.path, h.dir, allDrives() ? "On all drives" : "In subfolders", {
            positions: m?.positions,
            hint: h.dir ? ago(h.modified, now) : `${formatSize(h.size)} · ${ago(h.modified, now)}`,
            meta: { dir: h.dir, size: h.size, modified: h.modified },
          }));
      }
    }
    if (indexable()) {
      const n = f && samePath(f.root, root()) && f.query === q ? f.result.matched : null;
      out.push({
        key: "all",
        group: "",
        label: n !== null ? `Show all ${n.toLocaleString()} result${n === 1 ? "" : "s"} in the list` : `Search subfolders for "${q.trim()}"`,
        icon: () => <IconLayers size={15} />,
        hint: "Shift+Enter",
        run: showAll,
      });
    }
    return out;
  });

  const hotRow = (): Row | undefined => rows()[Math.min(hot(), rows().length - 1)];
  /** The highlighted file or folder, shown beside the list when there is room. */
  const preview = createMemo(() => {
    const r = hotRow();
    return r?.path && r.meta && place().width + PREVIEW_WIDTH <= window.innerWidth - 24 ? { path: r.path, label: r.label, ...r.meta } : null;
  });
  const move = (to: number) => setHot(Math.max(0, Math.min(to, rows().length - 1)));
  createEffect(() => {
    const i = Math.min(hot(), rows().length - 1);
    queueMicrotask(() => list?.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" }));
  });

  /** The rest of the best name the last word starts, shown faintly (only with the caret at the end). */
  const ghost = createMemo(() => {
    if (!open() || deep() || caret() !== value().length) return "";
    const names = rows().filter((r) => r.path).map((r) => r.label);
    return ghostFor(value(), names);
  });

  const status = createMemo(() => {
    if (failure()) return failure()!;
    if (busy() === "index") return `Indexing ${baseName(root()) || root()}… the first search here takes a moment`;
    if (busy() === "slow") return "Searching…";
    const f = found();
    if (open() && !deep() && value().trim() && f && samePath(f.root, root()) && f.query === value()) {
      if (f.pending.length) {
        const drives = (list: readonly string[]) => list.map((d) => d.replace(/[\\/]+$/, "")).join(" ");
        return f.searched.length
          ? `Indexing ${drives(f.pending)}… showing ${drives(f.searched)} so far`
          : `Indexing ${drives(f.pending)}… results appear as each drive is ready`;
      }
      const on = f.searched.length ? ` on ${f.searched.length} drive${f.searched.length === 1 ? "" : "s"}` : "";
      return `${f.result.matched.toLocaleString()} match${f.result.matched === 1 ? "" : "es"} in ${f.result.indexed.toLocaleString()} items${on} · ${Math.max(1, Math.round(f.result.elapsedMs))} ms`;
    }
    return null;
  });

  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    const r = hotRow();
    const list_ = open() && rows().length > 0;
    if (e.key === "Escape") {
      if (open() && value()) return hide();
      if (deep()) tab().exitSearch();
      else tab().setFilter("");
      hide();
      return input.blur();
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open()) return show();
      // Past the last row, go on into the file list.
      if (!list_ || hot() >= rows().length - 1) return finish();
      return move(hot() + 1);
    }
    if (e.key === "ArrowUp" && list_) {
      e.preventDefault();
      return move(hot() - 1);
    }
    if ((e.key === "PageDown" || e.key === "PageUp") && list_) {
      e.preventDefault();
      return move(hot() + (e.key === "PageDown" ? 8 : -8));
    }
    if (e.key === "Tab" && !e.shiftKey) {
      const g = ghost();
      if (g) {
        e.preventDefault();
        return putText(value() + g);
      }
      if (r?.complete !== undefined && list_) {
        e.preventDefault();
        return r.run();
      }
      return;
    }
    if (e.key === "Delete" && e.shiftKey && r?.forget && list_) {
      e.preventDefault();
      return r.forget();
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey && !e.altKey) return showAll();
      if (!list_ || !r) return finish();
      if (e.altKey) return r.props?.();
      if (e.ctrlKey) return r.reveal ? r.reveal() : r.run();
      return r.run();
    }
  };

  const hints = createMemo(() => {
    const r = hotRow();
    const out: { keys: string; label: string }[] = [];
    if (r) out.push({ keys: "Enter", label: r.complete !== undefined ? "Use" : "Open" });
    if (r?.reveal) out.push({ keys: "Ctrl+Enter", label: "Show in folder" });
    if (ghost() || r?.complete !== undefined) out.push({ keys: "Tab", label: "Complete" });
    if (!deep() && value().trim() && indexable()) out.push({ keys: "Shift+Enter", label: "All results" });
    if (r?.props) out.push({ keys: "Alt+Enter", label: "Properties" });
    if (r?.forget) out.push({ keys: "Shift+Del", label: "Forget" });
    return out;
  });

  const placeholder = () => (deep() ? "Search subfolders  ext: size: dm: re: content:" : allDrives() ? "Find files on all drives" : indexable() ? "Find files and folders" : "Filter");

  return (
    <div ref={box} class="search" classList={{ deep: deep(), invalid: !!tab().search()?.error || !!failure(), finding: open() }}>
      <button
        class="scope-btn"
        title={deep() ? "Searching subfolders — click to filter this folder only" : "Filtering this folder — click to search subfolders" + keybindings.keyParen("search.tree")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggleScope}
      >
        {deep() ? <IconLayers size={14} /> : <IconSearch size={14} />}
      </button>
      <div class="search-field">
        <Show when={ghost()}>
          <div class="search-ghost" aria-hidden="true">
            <span class="search-ghost-typed">{value()}</span>
            {ghost()}
          </div>
        </Show>
        <input
          ref={(el) => {
            input = el;
            props.ref(el);
          }}
          placeholder={placeholder()}
          value={value()}
          spellcheck={false}
          role="combobox"
          aria-expanded={open() && rows().length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="both"
          onFocus={show}
          onBlur={hide}
          onInput={(e) => {
            setText(e.currentTarget.value);
            setCaret(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
            setHot(0);
            if (!open()) show();
          }}
          onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onClick={(e) => {
            setCaret(e.currentTarget.selectionStart ?? 0);
            if (!open()) show();
          }}
          onKeyDown={onKey}
        />
      </div>
      <Show when={busy()}>
        <span class="search-busy" aria-label="Searching" />
      </Show>
      <Show when={tab().search()?.error}>{(err) => <span class="search-error" role="alert">{err()}</span>}</Show>
      <Show when={open() && (rows().length > 0 || status())}>
        <Portal>
          <div
            class="finder"
            style={{ top: `${place().top}px`, right: `${place().right}px`, width: `${place().width + (preview() ? PREVIEW_WIDTH : 0)}px` }}
            // Clicking in the finder must not take the focus from the box (which would close it).
            onMouseDown={(e) => e.preventDefault()}
          >
            <Show when={!deep()}>
              <div class="finder-chips" role="toolbar" aria-label="Filters">
                <For each={CHIPS}>
                  {(c) => (
                    <button class="finder-chip" classList={{ on: hasChip(value(), c.token) }} aria-pressed={hasChip(value(), c.token)} title={c.token} onClick={() => putText(toggleChip(value(), c.token))}>
                      {c.label}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <div class="finder-split">
            <div class="finder-list" role="listbox" id={`${id}-list`} ref={list}>
              <For each={rows()}>
                {(r, i) => (
                  <>
                    <Show when={r.group && r.group !== rows()[i() - 1]?.group}>
                      <div class="palette-group">{r.group}</div>
                    </Show>
                    <div
                      class="palette-row finder-row"
                      role="option"
                      data-i={i()}
                      aria-selected={hot() === i()}
                      classList={{ hot: hot() === i(), "finder-all": r.key === "all" }}
                      onMouseMove={() => hot() !== i() && setHot(i())}
                      onClick={(e) => (e.ctrlKey && r.reveal ? r.reveal() : r.run())}
                    >
                      <span class="palette-main">
                        <span class="palette-icon" aria-hidden="true">{r.icon()}</span>
                        <span class="finder-name">
                          <Highlight text={r.label} positions={r.positions} />
                        </span>
                        <Show when={r.sub}>
                          <span class="finder-sub">{r.sub}</span>
                        </Show>
                      </span>
                      <Show when={r.hint}>
                        <span class="palette-hint">{r.hint}</span>
                      </Show>
                    </div>
                  </>
                )}
              </For>
            </div>
            <Show when={preview()} keyed>
              {(p) => (
                <div class="finder-preview" aria-hidden="true">
                  <div class="finder-preview-thumb">
                    <GridThumb path={p.path} name={p.label} dir={p.dir} modified={p.modified ?? 0} virtual={false} size={PREVIEW_THUMB} />
                  </div>
                  <div class="finder-preview-name">{p.label}</div>
                  <div class="finder-preview-meta">{parentPath(p.path) ?? ""}</div>
                  <Show when={!p.dir && p.size !== undefined}>
                    <div class="finder-preview-meta">{formatSize(p.size ?? 0)}</div>
                  </Show>
                  <Show when={p.modified}>
                    <div class="finder-preview-meta">Modified {formatDate(p.modified ?? 0)}</div>
                  </Show>
                </div>
              )}
            </Show>
            </div>
            <div class="palette-foot finder-foot" aria-live="polite">
              <Show when={status()}>
                <span class="finder-status" classList={{ bad: !!failure() }}>
                  {status()}
                </span>
              </Show>
              <For each={hints()}>
                {(h) => (
                  <span class="palette-key">
                    <kbd>{h.keys}</kbd> {h.label}
                  </span>
                )}
              </For>
            </div>
          </div>
        </Portal>
      </Show>
    </div>
  );
}
