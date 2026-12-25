// Helpers for in-preview text search (DOM highlighting & plain text),
// Markdown heading extraction (outline/TOC), and safe HTML preview detection.

export interface HeadingItem {
  readonly id: string;
  readonly level: number;
  readonly text: string;
}

const MAX_HIGHLIGHTS = 1000;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "BUTTON"]);

/** Whether a preview payload represents an HTML document suitable for webpage rendering. */
export function isHtmlPreview(kind: string, lang: string | null | undefined, name?: string): boolean {
  if (kind !== "code") return false;
  if (lang === "html") return true;
  if (!name) return false;
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return ext === "html" || ext === "htm" || ext === "xhtml";
}

/** Removes all `<mark class="find-hit">` wrappers inserted by `highlightDom`. */
export function clearHighlights(root: HTMLElement | null | undefined): void {
  if (!root) return;
  const marks = root.querySelectorAll("mark.find-hit");
  if (marks.length === 0) return;
  const parents = new Set<Node>();
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parents.add(parent);
    parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
  }
  for (const parent of parents) {
    parent.normalize();
  }
}

/**
 * Highlights all occurrences of `query` inside text nodes under `root`.
 * Returns the list of created `<mark>` elements (capped at MAX_HIGHLIGHTS).
 */
export function highlightDom(root: HTMLElement | null | undefined, query: string, caseSensitive = false): HTMLElement[] {
  if (!root) return [];
  clearHighlights(root);
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];

  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  let current: Node | null;
  while ((current = walker.nextNode())) {
    textNodes.push(current as Text);
  }

  const hits: HTMLElement[] = [];
  for (const node of textNodes) {
    if (hits.length >= MAX_HIGHLIGHTS) break;
    const raw = node.nodeValue ?? "";
    const hay = caseSensitive ? raw : raw.toLowerCase();
    let idx = hay.indexOf(needle);
    if (idx < 0) continue;

    const frag = document.createDocumentFragment();
    let cursor = 0;
    while (idx >= 0 && hits.length < MAX_HIGHLIGHTS) {
      if (idx > cursor) {
        frag.appendChild(document.createTextNode(raw.slice(cursor, idx)));
      }
      const mark = document.createElement("mark");
      mark.className = "find-hit";
      mark.textContent = raw.slice(idx, idx + query.length);
      frag.appendChild(mark);
      hits.push(mark);
      cursor = idx + query.length;
      idx = hay.indexOf(needle, cursor);
    }
    if (cursor < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(cursor)));
    }
    node.parentNode?.replaceChild(frag, node);
  }
  return hits;
}

/** Moves the `.current` class to the hit at `index` and optionally scrolls it into view. */
export function setActiveHit(hits: readonly HTMLElement[], index: number, scroll = true): void {
  for (let i = 0; i < hits.length; i++) {
    const active = i === index;
    hits[i].classList.toggle("current", active);
    if (active && scroll) {
      hits[i].scrollIntoView?.({ block: "center", behavior: "smooth" });
    }
  }
}

/** Wraps an index into `[0, count - 1]`. Returns `-1` when `count <= 0`. */
export function stepHitIndex(current: number, delta: 1 | -1, count: number): number {
  if (count <= 0) return -1;
  const base = current < 0 ? 0 : current;
  return (base + delta + count) % count;
}

/** Counts non-overlapping occurrences of `query` in `text`. */
export function countOccurrences(text: string, query: string, caseSensitive = false): number {
  if (!query) return 0;
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  let count = 0;
  let at = 0;
  while ((at = hay.indexOf(needle, at)) >= 0) {
    count++;
    at += needle.length;
  }
  return count;
}

/**
 * Extracts headings from a rendered Markdown container and assigns stable unique IDs
 * so the outline drawer can jump directly to any section.
 */
export function collectHeadings(root: HTMLElement | null | undefined): HeadingItem[] {
  if (!root) return [];
  const used = new Map<string, number>();
  const items: HeadingItem[] = [];
  const nodes = root.querySelectorAll("h1, h2, h3, h4, h5, h6");
  for (const el of nodes) {
    const text = (el.textContent ?? "").trim();
    if (!text) continue;
    const level = Number(el.tagName[1]);
    const base =
      el.id ||
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .trim()
        .replace(/\s+/g, "-") ||
      "section";
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    const id = seen === 0 ? `md-${base}` : `md-${base}-${seen}`;
    el.id = id;
    items.push({ id, level, text });
  }
  return items;
}

/** Computes a quick reading summary for Markdown/text content. */
export function wordCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}
