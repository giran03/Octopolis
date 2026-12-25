// Inspector previews for fonts, tables (CSV, TSV, JSON Lines), Markdown, HTML,
// syntax-highlighted code, plain text and text file details.
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show, type Accessor } from "solid-js";
import { editFiles } from "../actions";
import { errorText, installFont, previewUrl } from "../lib/ipc";
import {
  clearHighlights,
  collectHeadings,
  highlightDom,
  setActiveHit,
  stepHitIndex,
  wordCount,
  type HeadingItem,
} from "../lib/previewFind";
import { MAX_TABLE_ROWS, sortRows, toTable } from "../lib/table";
import { inspector } from "../state/inspector";
import { keybindings } from "../state/keybindings";
import { ui } from "../state/ui";
import { IconClose, IconDown, IconSearch, IconUp } from "./Icons";
import { Segmented, type Option } from "./settings/controls";

const MAX_CODE_LINES = 4000;

type MdMode = "preview" | "source";
const MD_MODES: readonly Option<MdMode>[] = [
  { value: "preview", label: "Preview" },
  { value: "source", label: "Source" },
];

type HtmlMode = "page" | "code";
const HTML_MODES: readonly Option<HtmlMode>[] = [
  { value: "page", label: "Webpage" },
  { value: "code", label: "Code" },
];

/** "UTF-8 · Windows (CRLF) · 120 lines" and an Open in editor button. */
export function TextDetails(props: { path: string; details: readonly [string, string][] }) {
  const get = (k: string) => props.details.find(([n]) => n === k)?.[1];
  const summary = () => [get("Type"), get("Encoding"), get("Line endings"), get("Lines") && `${get("Lines")} lines`].filter(Boolean).join(" · ");
  return (
    <div class="text-details small">
      <span class="muted">{summary()}</span>
      {/* Office documents show extracted text, so opening them as text in an editor makes no sense. */}
      <Show when={!get("Type")}>
        <button class="link-btn" title={`Open in editor${keybindings.keyParen("file.edit")}`} onClick={() => void editFiles([props.path])}>
          Open in editor
        </button>
      </Show>
    </div>
  );
}

/** Shared live search bar state & DOM highlighting controller for preview views. */
function createPreviewFind(
  getRoot: () => HTMLElement | undefined,
  recomputeKey: Accessor<unknown>,
) {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [caseSensitive, setCaseSensitive] = createSignal(false);
  const [hitCount, setHitCount] = createSignal(0);
  const [hitIndex, setHitIndex] = createSignal(-1);
  let inputRef: HTMLInputElement | undefined;
  let hits: HTMLElement[] = [];

  const run = (scrollToCurrent: boolean) => {
    const root = getRoot();
    if (!root) {
      hits = [];
      setHitCount(0);
      setHitIndex(-1);
      return;
    }
    if (!open() || !query()) {
      clearHighlights(root);
      hits = [];
      setHitCount(0);
      setHitIndex(-1);
      return;
    }
    hits = highlightDom(root, query(), caseSensitive());
    setHitCount(hits.length);
    if (hits.length === 0) {
      setHitIndex(-1);
      return;
    }
    const next = hitIndex() >= 0 && hitIndex() < hits.length ? hitIndex() : 0;
    setHitIndex(next);
    setActiveHit(hits, next, scrollToCurrent);
  };

  let findTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    void recomputeKey();
    const isOpen = open();
    const q = query();
    void caseSensitive();
    clearTimeout(findTimer);
    if (!isOpen || !q) {
      run(false);
      return;
    }
    findTimer = setTimeout(() => run(false), 60);
  });

  onCleanup(() => {
    clearTimeout(findTimer);
    clearHighlights(getRoot());
  });

  const step = (delta: 1 | -1) => {
    if (hits.length === 0) return;
    const next = stepHitIndex(hitIndex(), delta, hits.length);
    setHitIndex(next);
    setActiveHit(hits, next, true);
  };

  const openAndFocus = () => {
    setOpen(true);
    queueMicrotask(() => {
      inputRef?.focus();
      inputRef?.select();
    });
  };

  const close = () => {
    setOpen(false);
    clearHighlights(getRoot());
    hits = [];
    setHitCount(0);
    setHitIndex(-1);
  };

  const onInput = (value: string) => {
    setHitIndex(0);
    setQuery(value);
  };

  const toggleCase = () => {
    setHitIndex(0);
    setCaseSensitive((v) => !v);
  };

  const bindInput = (el: HTMLInputElement) => {
    inputRef = el;
  };

  return { open, query, caseSensitive, hitCount, hitIndex, step, openAndFocus, close, onInput, toggleCase, bindInput };
}

function PreviewFindBar(props: { find: ReturnType<typeof createPreviewFind> }) {
  const f = props.find;
  const label = () => {
    if (!f.query()) return "";
    if (f.hitCount() === 0) return "No matches";
    return `${f.hitIndex() + 1} / ${f.hitCount()}`;
  };
  return (
    <Show when={f.open()}>
      <div class="preview-find-bar" role="search" aria-label="Find in preview">
        <IconSearch size={13} class="preview-find-icon" />
        <input
          ref={f.bindInput}
          class="preview-find-input"
          type="text"
          placeholder="Find in preview…"
          aria-label="Find in preview"
          spellcheck={false}
          value={f.query()}
          onInput={(e) => f.onInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              f.step(e.shiftKey ? -1 : 1);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              f.close();
            }
          }}
        />
        <Show when={label()}>
          <span class="preview-find-count num" classList={{ empty: f.hitCount() === 0 }}>
            {label()}
          </span>
        </Show>
        <button
          class="media-ctrl-btn preview-find-case"
          classList={{ on: f.caseSensitive() }}
          aria-pressed={f.caseSensitive()}
          aria-label="Match case"
          data-tooltip="Match case"
          onClick={f.toggleCase}
        >
          Aa
        </button>
        <button
          class="media-ctrl-btn"
          aria-label="Previous match"
          data-tooltip="Previous match (Shift+Enter)"
          disabled={f.hitCount() === 0}
          onClick={() => f.step(-1)}
        >
          <IconUp size={12} />
        </button>
        <button
          class="media-ctrl-btn"
          aria-label="Next match"
          data-tooltip="Next match (Enter)"
          disabled={f.hitCount() === 0}
          onClick={() => f.step(1)}
        >
          <IconDown size={12} />
        </button>
        <button
          class="media-ctrl-btn"
          aria-label="Close find"
          data-tooltip="Close (Esc)"
          onClick={f.close}
        >
          <IconClose size={12} />
        </button>
      </div>
    </Show>
  );
}

/** Handles Ctrl/Cmd+F when focus is inside a preview view. */
function handleFindShortcut(e: KeyboardEvent, openFind: () => void) {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    e.stopPropagation();
    openFind();
  }
}

/** Returns true when a URL is a relative local path (not http/https/data/blob/protocol-relative). */
function isRelativeAssetUrl(url: string): boolean {
  const u = url.trim();
  if (!u || u.startsWith("#") || u.startsWith("/") || u.startsWith("//")) return false;
  return !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u);
}

/** Rewrites relative `img[src]` and `source[srcset]` attributes to point through `octopreview`. */
function rewriteRelativeAssets(root: HTMLElement, baseUrl: string) {
  const resolve = (raw: string) => {
    try {
      return new URL(raw, baseUrl).toString();
    } catch {
      return raw;
    }
  };
  for (const img of root.querySelectorAll("img[src]")) {
    const src = img.getAttribute("src") ?? "";
    if (isRelativeAssetUrl(src)) {
      img.setAttribute("src", resolve(src));
    }
  }
  for (const source of root.querySelectorAll("source[srcset]")) {
    const srcset = source.getAttribute("srcset") ?? "";
    const rewritten = srcset
      .split(",")
      .map((entry) => {
        const trimmed = entry.trim();
        if (!trimmed) return trimmed;
        const [url, ...rest] = trimmed.split(/\s+/);
        if (!isRelativeAssetUrl(url)) return trimmed;
        return [resolve(url), ...rest].join(" ");
      })
      .join(", ");
    source.setAttribute("srcset", rewritten);
  }
}

/** Rendered Markdown preview with Source toggle, document Outline/TOC, local assets, and live Find. */
export function MarkdownView(props: { path: string; html: string; source: string | null }) {
  const [mode, setMode] = createSignal<MdMode>("preview");
  const [showOutline, setShowOutline] = createSignal(false);
  const [headings, setHeadings] = createSignal<HeadingItem[]>([]);
  let articleRef: HTMLElement | undefined;
  let sourceRef: HTMLPreElement | undefined;

  const find = createPreviewFind(
    () => (mode() === "preview" ? articleRef : sourceRef),
    () => `${mode()}:${props.html.length}:${props.source?.length ?? 0}`,
  );

  const words = createMemo(() => wordCount(props.source ?? ""));

  createEffect(() => {
    void props.html;
    const filePath = props.path;
    if (mode() !== "preview" || !articleRef) {
      setHeadings([]);
      return;
    }
    const root = articleRef;
    setHeadings(collectHeadings(root));
    for (const a of root.querySelectorAll("a[href]")) {
      if (!a.getAttribute("title")) {
        a.setAttribute("title", a.getAttribute("href") ?? "");
      }
    }
    const hasRelativeImg = [...root.querySelectorAll("img[src]")].some((el) =>
      isRelativeAssetUrl(el.getAttribute("src") ?? ""),
    );
    const hasRelativeSource = [...root.querySelectorAll("source[srcset]")].some((el) =>
      (el.getAttribute("srcset") ?? "")
        .split(",")
        .some((item) => isRelativeAssetUrl(item.trim().split(/\s+/)[0] ?? "")),
    );
    if (hasRelativeImg || hasRelativeSource) {
      let alive = true;
      void previewUrl(filePath)
        .then((docUrl) => {
          if (!alive) return;
          const base = docUrl.slice(0, docUrl.lastIndexOf("/") + 1);
          rewriteRelativeAssets(root, base);
        })
        .catch(() => {});
      onCleanup(() => {
        alive = false;
      });
    }
  });

  const jumpToHeading = (id: string) => {
    if (!articleRef) return;
    const el = articleRef.querySelector(`[id="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div
      class="preview-doc"
      tabIndex={-1}
      onKeyDown={(e) => handleFindShortcut(e, find.openAndFocus)}
    >
      <div class="inspector-media-bar preview-toolbar">
        <Show when={props.source !== null}>
          <Segmented label="Markdown view mode" btnClass="seg-preset" value={mode()} options={MD_MODES} onChange={setMode} />
        </Show>
        <div class="preview-toolbar-right">
          <Show when={mode() === "preview" && words() > 0}>
            <span class="muted small num preview-stat">{words().toLocaleString()} words</span>
          </Show>
          <Show when={mode() === "preview" && headings().length > 0}>
            <button
              class="media-ctrl-btn media-ctrl-text"
              classList={{ on: showOutline() }}
              aria-pressed={showOutline()}
              data-tooltip="Toggle document outline"
              onClick={() => setShowOutline((v) => !v)}
            >
              Outline
            </button>
          </Show>
          <Show when={mode() === "source"}>
            <button
              class="media-ctrl-btn media-ctrl-text"
              classList={{ on: inspector.wordWrap() }}
              aria-pressed={inspector.wordWrap()}
              data-tooltip="Toggle word wrap"
              onClick={inspector.toggleWordWrap}
            >
              Wrap
            </button>
          </Show>
          <button
            class="media-ctrl-btn"
            classList={{ on: find.open() }}
            aria-pressed={find.open()}
            aria-label="Find in preview"
            data-tooltip="Find in preview (Ctrl+F)"
            onClick={() => (find.open() ? find.close() : find.openAndFocus())}
          >
            <IconSearch size={13} />
          </button>
        </div>
      </div>
      <PreviewFindBar find={find} />
      <Show when={mode() === "preview" && showOutline() && headings().length > 0}>
        <nav class="md-outline" aria-label="Document outline">
          <For each={headings()}>
            {(h) => (
              <button
                class="md-outline-item"
                style={{ "padding-left": `${8 + (h.level - 1) * 12}px` }}
                title={h.text}
                onClick={() => jumpToHeading(h.id)}
              >
                {h.text}
              </button>
            )}
          </For>
        </nav>
      </Show>
      <div class="preview-scroll">
        <Show
          when={mode() === "preview"}
          fallback={
            <pre ref={sourceRef} class="plain preview-source" classList={{ nowrap: !inspector.wordWrap() }}>
              {props.source ?? ""}
            </pre>
          }
        >
          <article ref={articleRef} class="md" innerHTML={props.html} />
        </Show>
      </div>
    </div>
  );
}

/** HTML preview toggling between a full WebView2 render (via `octopreview`) and syntax-highlighted code. */
export function HtmlView(props: { path: string; text: string; lines: string[] | null; title: string }) {
  const [mode, setMode] = createSignal<HtmlMode>("page");
  const [allowScripts, setAllowScripts] = createSignal(true);
  const [frameSrc, setFrameSrc] = createSignal<string | null>(null);
  const [usingProtocol, setUsingProtocol] = createSignal(false);
  let codeRef: HTMLDivElement | undefined;

  createEffect(() => {
    const filePath = props.path;
    const htmlText = props.text;
    let alive = true;
    let ownedBlob: string | null = null;
    setFrameSrc(null);
    setUsingProtocol(false);

    void previewUrl(filePath)
      .then((url) => {
        if (!alive) return;
        setUsingProtocol(true);
        setFrameSrc(url);
      })
      .catch(() => {
        if (!alive) return;
        ownedBlob = URL.createObjectURL(new Blob([htmlText], { type: "text/html;charset=utf-8" }));
        setUsingProtocol(false);
        setFrameSrc(ownedBlob);
      });

    onCleanup(() => {
      alive = false;
      if (ownedBlob) URL.revokeObjectURL(ownedBlob);
    });
  });

  const find = createPreviewFind(
    () => (mode() === "code" ? codeRef : undefined),
    () => `${mode()}:${props.text.length}`,
  );

  const switchMode = (next: HtmlMode) => {
    setMode(next);
    if (next === "page" && find.open()) find.close();
  };

  const sandboxAttr = () => (allowScripts() ? "allow-scripts" : "");
  const shownLines = () => (props.lines ?? []).slice(0, MAX_CODE_LINES);

  return (
    <div
      class="preview-doc preview-html-wrap"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (mode() === "code") handleFindShortcut(e, find.openAndFocus);
      }}
    >
      <div class="inspector-media-bar preview-toolbar">
        <Segmented label="HTML preview mode" btnClass="seg-preset" value={mode()} options={HTML_MODES} onChange={switchMode} />
        <div class="preview-toolbar-right">
          <Show when={mode() === "page"}>
            <button
              class="media-ctrl-btn media-ctrl-text"
              classList={{ on: allowScripts() }}
              aria-pressed={allowScripts()}
              data-tooltip={allowScripts() ? "Scripts enabled in isolated sandbox (click to disable)" : "Scripts disabled (click to enable)"}
              onClick={() => setAllowScripts((v) => !v)}
            >
              JS
            </button>
            <span class="muted small preview-stat" title={usingProtocol() ? "Local CSS, images, fonts and scripts served read-only from this folder" : "Fallback static preview (sibling assets unavailable)"}>
              {usingProtocol() ? "Sandboxed" : "Static"}
            </span>
          </Show>
          <Show when={mode() === "code"}>
            <button
              class="media-ctrl-btn media-ctrl-text"
              classList={{ on: inspector.wordWrap() }}
              aria-pressed={inspector.wordWrap()}
              data-tooltip="Toggle word wrap"
              onClick={inspector.toggleWordWrap}
            >
              Wrap
            </button>
            <button
              class="media-ctrl-btn"
              classList={{ on: find.open() }}
              aria-pressed={find.open()}
              aria-label="Find in preview"
              data-tooltip="Find in preview (Ctrl+F)"
              onClick={() => (find.open() ? find.close() : find.openAndFocus())}
            >
              <IconSearch size={13} />
            </button>
          </Show>
        </div>
      </div>
      <Show when={mode() === "code"}>
        <PreviewFindBar find={find} />
      </Show>
      <Show
        when={mode() === "page" && frameSrc()}
        fallback={
          mode() === "page" ? (
            <div class="preview-scroll">
              <p class="muted small">Loading webpage…</p>
            </div>
          ) : (
            <div class="preview-scroll">
              <div ref={codeRef} class="code" classList={{ wrap: inspector.wordWrap() }}>
                <Show when={props.lines && props.lines.length > 0} fallback={<pre class="plain" classList={{ nowrap: !inspector.wordWrap() }}>{props.text}</pre>}>
                  <For each={shownLines()}>{(html) => <div class="code-line" innerHTML={html || " "} />}</For>
                  <Show when={(props.lines?.length ?? 0) > MAX_CODE_LINES}>
                    <div class="muted small">{((props.lines?.length ?? 0) - MAX_CODE_LINES).toLocaleString()} more lines not shown</div>
                  </Show>
                </Show>
              </div>
            </div>
          )
        }
      >
        {(url) => (
          <iframe
            class="preview-html"
            src={url()}
            sandbox={sandboxAttr()}
            title={`${props.title} (sandboxed HTML preview)`}
          />
        )}
      </Show>
    </div>
  );
}

/** Syntax-highlighted code preview with word wrap toggle and live Find. */
export function CodeView(props: { lines: string[] }) {
  let codeRef: HTMLDivElement | undefined;
  const shown = () => props.lines.slice(0, MAX_CODE_LINES);
  const find = createPreviewFind(
    () => codeRef,
    () => props.lines.length,
  );

  return (
    <div
      class="preview-doc"
      tabIndex={-1}
      onKeyDown={(e) => handleFindShortcut(e, find.openAndFocus)}
    >
      <div class="inspector-media-bar preview-toolbar">
        <span class="muted small num preview-stat">{props.lines.length.toLocaleString()} lines</span>
        <div class="preview-toolbar-right">
          <button
            class="media-ctrl-btn media-ctrl-text"
            classList={{ on: inspector.wordWrap() }}
            aria-pressed={inspector.wordWrap()}
            data-tooltip="Toggle word wrap"
            onClick={inspector.toggleWordWrap}
          >
            Wrap
          </button>
          <button
            class="media-ctrl-btn"
            classList={{ on: find.open() }}
            aria-pressed={find.open()}
            aria-label="Find in preview"
            data-tooltip="Find in preview (Ctrl+F)"
            onClick={() => (find.open() ? find.close() : find.openAndFocus())}
          >
            <IconSearch size={13} />
          </button>
        </div>
      </div>
      <PreviewFindBar find={find} />
      <div class="preview-scroll">
        <div ref={codeRef} class="code" classList={{ wrap: inspector.wordWrap() }}>
          <For each={shown()}>{(html) => <div class="code-line" innerHTML={html || " "} />}</For>
          <Show when={props.lines.length > MAX_CODE_LINES}>
            <div class="muted small">{(props.lines.length - MAX_CODE_LINES).toLocaleString()} more lines not shown</div>
          </Show>
        </div>
      </div>
    </div>
  );
}

/** Plain text preview with word wrap toggle and live Find. */
export function PlainTextView(props: { text: string }) {
  let preRef: HTMLPreElement | undefined;
  const find = createPreviewFind(
    () => preRef,
    () => props.text.length,
  );
  const words = createMemo(() => wordCount(props.text));

  return (
    <div
      class="preview-doc"
      tabIndex={-1}
      onKeyDown={(e) => handleFindShortcut(e, find.openAndFocus)}
    >
      <div class="inspector-media-bar preview-toolbar">
        <span class="muted small num preview-stat">{words().toLocaleString()} words</span>
        <div class="preview-toolbar-right">
          <button
            class="media-ctrl-btn media-ctrl-text"
            classList={{ on: inspector.wordWrap() }}
            aria-pressed={inspector.wordWrap()}
            data-tooltip="Toggle word wrap"
            onClick={inspector.toggleWordWrap}
          >
            Wrap
          </button>
          <button
            class="media-ctrl-btn"
            classList={{ on: find.open() }}
            aria-pressed={find.open()}
            aria-label="Find in preview"
            data-tooltip="Find in preview (Ctrl+F)"
            onClick={() => (find.open() ? find.close() : find.openAndFocus())}
          >
            <IconSearch size={13} />
          </button>
        </div>
      </div>
      <PreviewFindBar find={find} />
      <div class="preview-scroll">
        <pre ref={preRef} class="plain" classList={{ nowrap: !inspector.wordWrap() }}>
          {props.text}
        </pre>
      </div>
    </div>
  );
}

const ROW_PX = 24;
const OVERSCAN = 8;

/** Sortable, filterable, virtualised table with a switch back to the raw text. */
export function TableView(props: { name: string; text: string; truncated: boolean }) {
  const table = createMemo(() => toTable(props.name, props.text));
  const [sort, setSort] = createSignal<{ col: number; desc: boolean } | null>(null);
  const [raw, setRaw] = createSignal(false);
  const [filter, setFilter] = createSignal("");
  const [scrollTop, setScrollTop] = createSignal(0);
  const [height, setHeight] = createSignal(400);
  const filtered = createMemo(() => {
    const q = filter().trim().toLowerCase();
    const base = table().rows;
    if (!q) return base;
    return base.filter((row) => row.some((cell) => cell?.toLowerCase().includes(q)));
  });
  const rows = createMemo(() => {
    const s = sort();
    const list = filtered();
    return s ? sortRows(list, s.col, s.desc) : list;
  });
  const first = () => Math.max(0, Math.floor(scrollTop() / ROW_PX) - OVERSCAN);
  const visible = () => rows().slice(first(), first() + Math.ceil(height() / ROW_PX) + OVERSCAN * 2);
  const clickHeader = (col: number) => setSort((s) => (s?.col !== col ? { col, desc: false } : s.desc ? null : { col, desc: true }));
  let scroller: HTMLDivElement | undefined;
  const ro = new ResizeObserver(() => scroller && setHeight(scroller.clientHeight));
  onCleanup(() => ro.disconnect());
  const cols = () => `repeat(${table().header.length}, minmax(80px, max-content))`;

  return (
    <div class="table-view">
      <div class="text-details small">
        <span class="muted">
          {filter().trim()
            ? `${rows().length.toLocaleString()} / ${table().rows.length.toLocaleString()} rows`
            : `${table().rows.length.toLocaleString()} rows`}
          {" · "}
          {table().header.length} columns
          {props.truncated || table().truncated ? ` · first ${Math.min(table().rows.length, MAX_TABLE_ROWS).toLocaleString()} shown` : ""}
        </span>
        <button class="link-btn" aria-pressed={raw()} onClick={() => setRaw((v) => !v)}>
          {raw() ? "Show as table" : "Show raw text"}
        </button>
      </div>
      <Show when={!raw()}>
        <div class="table-filter-bar">
          <IconSearch size={12} class="preview-find-icon" />
          <input
            class="preview-find-input"
            type="text"
            placeholder="Filter rows…"
            aria-label="Filter table rows"
            spellcheck={false}
            value={filter()}
            onInput={(e) => {
              setFilter(e.currentTarget.value);
              setScrollTop(0);
              if (scroller) scroller.scrollTop = 0;
            }}
          />
          <Show when={filter()}>
            <button class="media-ctrl-btn" aria-label="Clear filter" onClick={() => setFilter("")}>
              <IconClose size={12} />
            </button>
          </Show>
        </div>
      </Show>
      <Show when={!raw()} fallback={<pre class="plain">{props.text}</pre>}>
        <div
          class="table-scroll"
          role="grid"
          aria-rowcount={rows().length + 1}
          aria-colcount={table().header.length}
          ref={(el) => {
            scroller = el;
            ro.observe(el);
          }}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          <div class="table-row table-head" role="row" style={{ "grid-template-columns": cols() }}>
            <For each={table().header}>
              {(h, i) => (
                <button
                  class="table-cell"
                  role="columnheader"
                  aria-sort={sort()?.col === i() ? (sort()!.desc ? "descending" : "ascending") : "none"}
                  title={h}
                  onClick={() => clickHeader(i())}
                >
                  {h}
                  <Show when={sort()?.col === i()}>{sort()!.desc ? " ↓" : " ↑"}</Show>
                </button>
              )}
            </For>
          </div>
          <div style={{ height: `${rows().length * ROW_PX}px`, position: "relative" }}>
            <For each={visible()}>
              {(r, i) => (
                <div
                  class="table-row"
                  role="row"
                  aria-rowindex={first() + i() + 2}
                  style={{ "grid-template-columns": cols(), top: `${(first() + i()) * ROW_PX}px` }}
                >
                  <For each={table().header}>
                    {(_, c) => (
                      <span class="table-cell" role="gridcell" title={r[c()]}>
                        {r[c()] ?? ""}
                      </span>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
  );
}

const SIZES = [12, 16, 20, 28, 40, 56, 72];
const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789&@?!%$€£(){}[]<>/\\*#+-=.,:;'\"";
let fontSerial = 0;

/** Font specimen: sample text at several sizes, a glyph grid, and Install. */
export function FontView(props: { path: string; name: string; data: ArrayBuffer }) {
  const family = `octo-preview-${++fontSerial}`;
  const [sample, setSample] = createSignal("The quick brown fox jumps over the lazy dog");
  let disposed = false;
  const [face] = createResource(async () => {
    const f = new FontFace(family, props.data);
    await f.load();
    if (disposed) return undefined;
    document.fonts.add(f);
    return f;
  });
  onCleanup(() => {
    disposed = true;
    const f = face();
    if (f) document.fonts.delete(f);
  });
  const install = async () => {
    try {
      await installFont(props.path);
    } catch (e) {
      ui.toast(`Couldn't install this font: ${errorText(e)}`);
    }
  };
  return (
    <div class="font-view">
      <div class="text-details small">
        <input class="text-input font-sample" aria-label="Sample text" spellcheck={false} value={sample()} onInput={(e) => setSample(e.currentTarget.value)} />
        <button class="btn" onClick={() => void install()}>Install</button>
      </div>
      <Show when={!face.error} fallback={<p class="error-text">This font couldn't be read.</p>}>
        <Show when={face()} fallback={<p class="muted small">Loading font…</p>}>
          <div style={{ "font-family": `"${family}"` }}>
            <p class="font-hero">{props.name.replace(/\.[^.]+$/, "")}</p>
            <For each={SIZES}>
              {(px) => (
                <div class="font-line">
                  <span class="muted small num">{px}</span>
                  <span style={{ "font-size": `${px}px` }}>{sample() || " "}</span>
                </div>
              )}
            </For>
            <div class="glyph-grid" aria-label="Characters">
              <For each={[...GLYPHS]}>{(g) => <span>{g}</span>}</For>
            </div>
          </div>
        </Show>
      </Show>
    </div>
  );
}
