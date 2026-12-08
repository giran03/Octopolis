// Pure helpers for the search-bar finder: the word being typed, completing filters, the inline suggestion,
// and ranking hits so the likeliest one comes first.
import { baseName } from "./paths";

/** The filters the search understands, with what each does. */
export const FILTERS: readonly { readonly key: string; readonly hint: string; readonly example: string }[] = [
  { key: "ext:", hint: "File extension", example: "ext:pdf,docx" },
  { key: "type:", hint: "Only files or only folders", example: "type:dir" },
  { key: "dm:", hint: "Date modified", example: "dm:week" },
  { key: "size:", hint: "File size", example: "size:>10mb" },
  { key: "tag:", hint: "Items with a tag", example: "tag:work" },
  { key: "content:", hint: "Text inside files (slower)", example: "content:invoice" },
  { key: "re:", hint: "Regular expression on the name", example: "re:^IMG_\\d+" },
];

const FILTER_KEYS = new Set(FILTERS.map((f) => f.key.slice(0, -1)));

const VALUES: Readonly<Record<string, readonly (readonly [value: string, hint: string])[]>> = {
  type: [["file", "Only files"], ["dir", "Only folders"]],
  dm: [["today", "Changed today"], ["yesterday", "Changed yesterday"], ["week", "In the last 7 days"], ["month", "In the last 30 days"], ["year", "In the last year"]],
  size: [[">1mb", "Over 1 MB"], [">10mb", "Over 10 MB"], [">100mb", "Over 100 MB"], [">1gb", "Over 1 GB"], ["<100kb", "Under 100 KB"]],
};

export interface Token {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The whitespace-separated word the caret is in (or just after). */
export function tokenAt(text: string, caret: number): Token {
  let start = Math.min(caret, text.length);
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  let end = Math.min(caret, text.length);
  while (end < text.length && !/\s/.test(text[end])) end++;
  return { start, end, text: text.slice(start, end) };
}

/** Whether a word is a filter (`ext:pdf`) rather than text to match. */
export const isFilterWord = (word: string) => {
  const colon = word.indexOf(":");
  return colon > 0 && FILTER_KEYS.has(word.slice(0, colon).toLowerCase());
};

/** The text part of a query, without its filters. */
export const textOf = (query: string) =>
  query
    .split(/\s+/)
    .filter((w) => w && !isFilterWord(w))
    .join(" ");

export interface Completion {
  /** What replaces the word being typed. */
  readonly insert: string;
  readonly label: string;
  readonly hint: string;
}

/** What the word being typed can become: a filter name, or a value for the filter it starts. */
export function completionsFor(word: string, ctx: { readonly exts: readonly string[]; readonly tags: readonly string[] }): Completion[] {
  const colon = word.indexOf(":");
  if (colon < 0) {
    if (word.length < 2) return [];
    const w = word.toLowerCase();
    return FILTERS.filter((f) => f.key.startsWith(w) && f.key !== w).map((f) => ({ insert: f.key, label: f.key, hint: `${f.hint} · ${f.example}` }));
  }
  const key = word.slice(0, colon).toLowerCase();
  if (!FILTER_KEYS.has(key)) return [];
  const value = word.slice(colon + 1);
  if (key === "ext") {
    // A list (ext:pdf,do) completes its last item.
    const comma = value.lastIndexOf(",");
    const done = value.slice(0, comma + 1);
    const part = value.slice(comma + 1).replace(/^\./, "").toLowerCase();
    const have = new Set(done.toLowerCase().split(",").filter(Boolean));
    return ctx.exts
      .filter((e) => e.startsWith(part) && e !== part && !have.has(e))
      .slice(0, 8)
      .map((e) => ({ insert: `ext:${done}${e}`, label: `ext:${done}${e}`, hint: `.${e} files` }));
  }
  if (key === "tag") {
    const v = value.toLowerCase();
    return ctx.tags
      .filter((t) => t.toLowerCase().startsWith(v) && t.toLowerCase() !== v)
      .slice(0, 8)
      .map((t) => ({ insert: `tag:${/\s/.test(t) ? `"${t}"` : t}`, label: `tag:${t}`, hint: "Tagged items" }));
  }
  const v = value.toLowerCase();
  return (VALUES[key] ?? []).filter(([x]) => x.startsWith(v) && x !== v).map(([x, hint]) => ({ insert: `${key}:${x}`, label: `${key}:${x}`, hint }));
}

/** Replaces `token` in `text` with `insert`, adding a space after it so the next word can follow. */
export function applyCompletion(text: string, token: Token, insert: string): { text: string; caret: number } {
  const after = text.slice(token.end);
  const space = after.startsWith(" ") ? "" : " ";
  const next = text.slice(0, token.start) + insert + space + after;
  return { text: next, caret: token.start + insert.length + 1 };
}

/**
 * The rest of a name the last word is the start of, shown faint after the caret (Tab takes it).
 * `names` are the top results, best first. Empty when nothing fits.
 */
export function ghostFor(text: string, names: readonly string[]): string {
  if (!text || /\s$/.test(text)) return "";
  const word = tokenAt(text, text.length).text;
  if (!word || isFilterWord(word) || word.includes(":")) return "";
  const w = word.toLowerCase();
  for (const n of names) if (n.length > word.length && n.toLowerCase().startsWith(w)) return n.slice(word.length);
  return "";
}

/** How many separate runs the matched characters form ("rea" + "dme" is 2); 0 for no match. */
export function matchRuns(positions: readonly number[]): number {
  let runs = 0;
  for (let i = 0; i < positions.length; i++) if (i === 0 || positions[i] !== positions[i - 1] + 1) runs++;
  return runs;
}

/**
 * Whether a match reads as the text the user meant, not letters picked out of a long name
 * ("readme" in "NTUSER.DAT{2ad8…}" is not): at most one run per word, plus one.
 */
export function isTightMatch(positions: readonly number[], text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean).length || 1;
  return matchRuns(positions) <= words + 1;
}

/** How many folders deep `path` lies below `root`. */
export function depthBelow(root: string, path: string): number {
  const r = root.replace(/[\\/]+$/, "");
  const rest = path.slice(r.length).replace(/^[\\/]+/, "");
  return rest ? rest.split(/[\\/]/).length - 1 : 0;
}

/**
 * A hit's final rank: the fuzzy score, more for a name that is (or starts with) the text, for things opened
 * from here before, and a little less for each folder deeper it lies.
 */
export function finderScore(hit: { readonly path: string; readonly score: number }, text: string, root: string, used: number): number {
  const name = baseName(hit.path).toLowerCase();
  const t = text.trim().toLowerCase();
  const stem = name.replace(/\.[^.]+$/, "");
  let s = hit.score;
  if (t) {
    if (name === t || stem === t) s += 60;
    else if (name.startsWith(t)) s += 30;
    else if (name.includes(t)) s += 10;
  }
  s += Math.log2(1 + used) * 14;
  s -= Math.min(10, depthBelow(root, hit.path)) * 3;
  return s;
}

/** Extensions in a list of names, most common first (for completing `ext:`). */
export function commonExtensions(names: readonly string[], limit = 2000): string[] {
  const counts = new Map<string, number>();
  for (let i = 0; i < Math.min(names.length, limit); i++) {
    const n = names[i];
    const dot = n.lastIndexOf(".");
    if (dot <= 0 || dot === n.length - 1) continue;
    const e = n.slice(dot + 1).toLowerCase();
    if (e.length > 8 || /[\\/\s]/.test(e)) continue;
    counts.set(e, (counts.get(e) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([e]) => e);
}

/** One-click filters shown as chips above the finder's results. */
export const CHIPS: readonly { readonly label: string; readonly token: string }[] = [
  { label: "Files", token: "type:file" },
  { label: "Folders", token: "type:dir" },
  { label: "Today", token: "dm:today" },
  { label: "This week", token: "dm:week" },
  { label: "Pictures", token: "ext:jpg,jpeg,png,gif,webp,heic,bmp,svg" },
  { label: "Documents", token: "ext:pdf,doc,docx,xls,xlsx,ppt,pptx,txt,md,rtf,odt" },
  { label: "Videos", token: "ext:mp4,mkv,mov,avi,webm,wmv" },
  { label: "Over 100 MB", token: "size:>100mb" },
];

const keyOf = (token: string) => token.slice(0, token.indexOf(":") + 1).toLowerCase();
const words = (q: string) => q.split(/\s+/).filter(Boolean);

/** True when `query` has exactly this chip's filter. */
export function hasChip(query: string, token: string): boolean {
  return words(query).some((w) => w.toLowerCase() === token.toLowerCase());
}

/**
 * Turns a chip on or off: off removes its filter; on replaces any other filter of the same kind
 * (only one date or one type at a time) and adds it at the end.
 */
export function toggleChip(query: string, token: string): string {
  const on = hasChip(query, token);
  const kept = words(query).filter((w) => (on ? w.toLowerCase() !== token.toLowerCase() : !w.toLowerCase().startsWith(keyOf(token))));
  return on ? kept.join(" ") : [...kept, token].join(" ") + " ";
}
