// Properties (Alt+Enter): a General page (editable dates and attributes,
// checksums) and a Details page with the shell's own property list.
import { createResource, createSignal, For, Show } from "solid-js";
import { mergeDetails, ratingFor, starsOf, type MergedRow } from "../lib/detailsMerge";
import { formatDate, formatSize, typeLabel } from "../lib/format";
import { errorText, fileChecksum, fileDetails, folderStats, filePropertiesMany, setFileAttributes, setFileDetails, setFileTimes, type ChecksumKind, type FileAttributes, type FileProperties } from "../lib/ipc";
import { baseName, parentPath, samePath } from "../lib/paths";
import { ui } from "../state/ui";
import { workspace } from "../state/workspace";
import { Checkbox } from "./Checkbox";
import { DateTimeField } from "./DateTimeField";
import { FileIcon, MaterialIcon } from "./Icons";
import { Segmented } from "./settings/controls";

type Page = "general" | "details";
const PAGES = [
  { value: "general", label: "General" },
  { value: "details", label: "Details" },
] as const;
// The page last looked at, kept while the app runs.
const [page, setPage] = createSignal<Page>("general");

const copyText = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => ui.toast(`${what} copied`), () => ui.toast("Couldn't copy"));

const CHECKSUMS: readonly { kind: ChecksumKind; label: string }[] = [
  { kind: "sha256", label: "SHA-256" },
  { kind: "md5", label: "MD5" },
  { kind: "blake3", label: "BLAKE3" },
];

const ATTRS: readonly { key: keyof FileAttributes; label: string }[] = [
  { key: "readOnly", label: "Read-only" },
  { key: "hidden", label: "Hidden" },
  { key: "system", label: "System" },
  { key: "archive", label: "Ready for archiving" },
];

const DATES = [
  ["Created", "createdMs"],
  ["Modified", "modifiedMs"],
  ["Accessed", "accessedMs"],
] as const;

/** `<input type="datetime-local">` value for a time, in local time with seconds. */
export function toLocalInput(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Milliseconds for a `datetime-local` value, or null if empty or invalid. */
export function fromLocalInput(value: string): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

const STREAM_NOTES: Record<string, string> = { "Zone.Identifier": "marks the file as downloaded from the internet" };

export function PropertiesDialog(props: { paths: readonly string[] }) {
  const single = () => props.paths.length === 1;
  const [info, { refetch }] = createResource(
    () => [...props.paths],
    (paths) => filePropertiesMany(paths).catch(() => paths.map(() => null)),
  );
  const first = (): FileProperties | null => info()?.[0] ?? null;
  // A folder's contents are counted in the background once it's known to be one.
  const [stats] = createResource(
    () => (single() && first()?.isDir ? props.paths[0] : null),
    (path) => folderStats(path),
  );
  const known = () => (info() ?? []).filter((p): p is FileProperties => p !== null);

  // Edited values; null / empty means "unchanged".
  const [attrs, setAttrs] = createSignal<FileAttributes | null>(null);
  const [times, setTimes] = createSignal<{ createdMs?: number; modifiedMs?: number; accessedMs?: number }>({});
  const [saving, setSaving] = createSignal(false);
  const allHave = (key: keyof FileAttributes) => known().length > 0 && known().every((p) => p.attributes[key]);
  const shownAttrs = (): FileAttributes => attrs() ?? { readOnly: allHave("readOnly"), hidden: allHave("hidden"), system: allHave("system"), archive: allHave("archive") };
  const mixed = (key: keyof FileAttributes) => !attrs() && known().some((p) => p.attributes[key]) && !allHave(key);
  const dirty = () => attrs() !== null || Object.keys(times()).length > 0;

  const save = async () => {
    setSaving(true);
    try {
      const a = attrs();
      if (a) await setFileAttributes([...props.paths], a);
      if (single() && Object.keys(times()).length) await setFileTimes(props.paths[0], times());
      setAttrs(null);
      setTimes({});
      await refetch();
      for (const t of workspace.allTabs()) if (props.paths.some((p) => samePath(parentPath(p) ?? "", t.path()))) void t.refresh();
      ui.toast("Properties saved");
    } catch (e) {
      ui.toast(`Couldn't save: ${errorText(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const totalSize = () => known().reduce((s, p) => s + p.size, 0);
  const title = () => (single() ? baseName(props.paths[0]) || props.paths[0] : `${props.paths.length} items`);
  const close = () => ui.setPropertiesPaths(null);
  const range = () => {
    const times = known().map((p) => p.modifiedMs).filter((t) => t > 0);
    return times.length ? `${formatDate(Math.min(...times))} – ${formatDate(Math.max(...times))}` : "";
  };

  const showDetails = () => page() === "details";
  const summary = () => {
    const p = first();
    if (!single()) return `${formatSize(totalSize())} in all`;
    if (!p) return "";
    const kind = typeLabel(baseName(props.paths[0]), p.isDir);
    return p.isDir ? kind : `${kind} · ${formatSize(p.size)}`;
  };

  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        class="dialog props-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="props-title"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") close();
        }}
      >
        <header class="props-head">
          <span class="props-icon">
            <FileIcon name={single() ? baseName(props.paths[0]) : ""} isDir={single() ? !!first()?.isDir : false} link={!!first()?.linkTarget} size={32} />
          </span>
          <div class="props-heading">
            <h2 id="props-title" title={props.paths.join("\n")}>
              {title()}
            </h2>
            <span class="props-summary">{summary()}</span>
          </div>
          <Segmented label="Properties page" value={page()} options={PAGES} onChange={setPage} />
        </header>
        <Show when={info()} fallback={<p class="muted">Reading…</p>}>
          <Show when={!showDetails()} fallback={<Details paths={props.paths} />}>
            <section class="props-card">
              <dl class="props-grid">
                <Show when={single() && first()}>
                  {(p) => (
                    <>
                      <dt>Type</dt>
                      <dd>
                        {typeLabel(baseName(props.paths[0]), p().isDir)}
                        {p().linkTarget ? " (link)" : ""}
                      </dd>
                      <dt>Location</dt>
                      <dd class="props-path">
                        <span>{parentPath(props.paths[0]) ?? props.paths[0]}</span>
                        <button class="props-copy" title="Copy full path" aria-label="Copy full path" onClick={() => void copyText(props.paths[0], "Path")}>
                          <MaterialIcon name="content_copy" size={14} />
                        </button>
                      </dd>
                      <Show when={p().linkTarget}>
                        <dt>Points to</dt>
                        <dd class="props-path">{p().linkTarget}</dd>
                      </Show>
                    </>
                  )}
                </Show>
                <dt>Size</dt>
                <dd>
                  {single() && first()?.isDir ? (
                    <Show when={stats()} fallback={<span class="muted">{stats.error ? "Couldn't measure this folder" : "Calculating…"}</span>}>
                      {(s) => (
                        <>
                          {formatSize(s().bytes)} <span class="muted">({s().bytes.toLocaleString()} bytes)</span>
                        </>
                      )}
                    </Show>
                  ) : (
                    <>
                      {formatSize(totalSize())} <span class="muted">({totalSize().toLocaleString()} bytes)</span>
                    </>
                  )}
                </dd>
                <Show when={single() && first()?.sizeOnDisk != null}>
                  <dt>On disk</dt>
                  <dd>{formatSize(first()!.sizeOnDisk!)}</dd>
                </Show>
                <Show when={single() && first()?.isDir && stats()}>
                  {(s) => (
                    <>
                      <dt>Contains</dt>
                      <dd>
                        {s().files.toLocaleString()} {s().files === 1 ? "file" : "files"}, {s().folders.toLocaleString()} {s().folders === 1 ? "folder" : "folders"}
                      </dd>
                    </>
                  )}
                </Show>
                <Show when={single() && first()?.flags.length}>
                  <dt>Flags</dt>
                  <dd>{first()!.flags.join(", ")}</dd>
                </Show>
                <Show when={single() && first()?.hardLinks && first()!.hardLinks > 1}>
                  <dt>Hard links</dt>
                  <dd>{first()!.hardLinks} names share this file's contents</dd>
                </Show>
                <Show when={single() && first()?.streams.length}>
                  <dt>Extra streams</dt>
                  <dd>
                    <For each={first()!.streams}>
                      {([name, size]) => (
                        <div>
                          {name} · {formatSize(size)}
                          <Show when={STREAM_NOTES[name]}>
                            <span class="muted"> ({STREAM_NOTES[name]})</span>
                          </Show>
                        </div>
                      )}
                    </For>
                  </dd>
                </Show>
                <Show when={!single() && range()}>
                  <dt>Modified</dt>
                  <dd class="muted">{range()}</dd>
                </Show>
              </dl>
              <Show when={single() && first()?.volume}>
                {(v) => (
                  <div class="props-drive" title={`${formatSize(v().total - v().free)} used`}>
                    <div class="props-drive-text">
                      <span>
                        {v().root}
                        {v().fs ? ` · ${v().fs}` : ""}
                      </span>
                      <span class="muted">
                        {formatSize(v().free)} free of {formatSize(v().total)}
                      </span>
                    </div>
                    <div class="props-drive-bar" aria-hidden="true">
                      <span style={{ width: `${v().total ? Math.min(100, ((v().total - v().free) / v().total) * 100) : 0}%` }} />
                    </div>
                  </div>
                )}
              </Show>
            </section>
            <Show when={single() && first()}>
              {(p) => (
                <section class="props-card">
                  <h3 class="props-card-title">Dates</h3>
                  <dl class="props-grid props-dates">
                    <For each={DATES}>
                      {([label, key]) => (
                        <>
                          <dt>{label}</dt>
                          <dd>
                            <DateTimeField
                              class="props-date"
                              label={`${label} date`}
                              value={toLocalInput(times()[key] ?? p()[key])}
                              onChange={(v) => {
                                const ms = fromLocalInput(v);
                                if (ms !== null) setTimes((t) => ({ ...t, [key]: ms }));
                              }}
                            />
                          </dd>
                        </>
                      )}
                    </For>
                  </dl>
                </section>
              )}
            </Show>
            <section class="props-card">
              <h3 class="props-card-title">Attributes{single() ? "" : " (all selected items)"}</h3>
              <div class="props-attrs">
                <For each={ATTRS}>
                  {(a) => (
                    <Checkbox
                      class="props-check"
                      checked={shownAttrs()[a.key]}
                      indeterminate={mixed(a.key)}
                      onChange={(checked) => setAttrs({ ...shownAttrs(), [a.key]: checked })}
                    >
                      {a.label}
                    </Checkbox>
                  )}
                </For>
              </div>
            </section>
            <Show when={single() && first() && !first()!.isDir}>
              <Checksums path={props.paths[0]} />
            </Show>
          </Show>
        </Show>
        <div class="dialog-actions">
          <button class="btn" onClick={close}>
            {dirty() ? "Cancel" : "Close"}
          </button>
          <Show when={dirty()}>
            <button class="btn primary" disabled={saving()} onClick={() => void save()}>
              Save
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}

/** Items read at most for the Details page of a large selection. */
const MAX_DETAIL_ITEMS = 50;
/** A property handler that takes longer than this (a hung network share, say) gets a message instead. */
const DETAILS_TIMEOUT_MS = 10000;

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("Windows is taking too long to read the details")), ms))]);

/** The shell's Details list: what these items all have, with editable descriptive properties. */
function Details(props: { paths: readonly string[] }) {
  const [details, { refetch }] = createResource(
    () => props.paths.slice(0, MAX_DETAIL_ITEMS),
    (paths) => withTimeout(Promise.all(paths.map((p) => fileDetails(p))), DETAILS_TIMEOUT_MS).then(mergeDetails),
  );
  const save = async (key: string, text: string) => {
    try {
      await setFileDetails([...props.paths], [[key, text]]);
      await refetch();
      ui.toast("Details saved");
    } catch (e) {
      ui.toast(`Couldn't save: ${errorText(e)}`);
    }
  };
  const copyAll = () => {
    const text = (details()?.groups ?? []).map((g) => [g.title, ...g.rows.map((r) => `${r.name}: ${r.value ?? "(mixed)"}`)].filter(Boolean).join("\n")).join("\n\n");
    void copyText(text, "Details");
  };
  return (
    <div class="props-details">
      <Show when={!details.loading || details.latest} fallback={<p class="muted">Reading…</p>}>
        <Show when={!details.error} fallback={<p class="muted">Couldn't read the details: {errorText(details.error)}</p>}>
          <Show when={props.paths.length > MAX_DETAIL_ITEMS}>
            <p class="muted small">Showing what the first {MAX_DETAIL_ITEMS} items have in common.</p>
          </Show>
          <Show when={details()?.quickOnly}>
            <p class="muted small">Stored online or on a network share: showing quick details only, so nothing has to be downloaded.</p>
          </Show>
          <Show when={details()?.groups.length} fallback={<p class="muted">Windows has no details for {props.paths.length === 1 ? "this item" : "these items together"}.</p>}>
            <For each={details()!.groups}>
              {(g) => (
                <section class="props-card">
                  <Show when={g.title}>
                    <h3 class="props-card-title">{g.title}</h3>
                  </Show>
                  <dl class="props-grid">
                    <For each={g.rows}>
                      {(r) => (
                        <>
                          <dt>{r.name}</dt>
                          <dd class="props-value">
                            <Show when={r.editable} fallback={r.value ?? <span class="muted">Mixed</span>}>
                              <Show when={r.key === "System.Rating"} fallback={<EditableValue row={r} onSave={(t) => void save(r.key, t)} />}>
                                <Stars stars={starsOf(r.raw)} mixed={r.raw === null} onPick={(s) => void save(r.key, ratingFor(s))} />
                              </Show>
                            </Show>
                          </dd>
                        </>
                      )}
                    </For>
                  </dl>
                </section>
              )}
            </For>
            <button class="link-btn small props-copy-all" onClick={copyAll}>
              Copy all details
            </button>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

/** A property value that turns into a text box on click; Enter or leaving the box saves it. */
function EditableValue(props: { row: MergedRow; onSave: (text: string) => void }) {
  const [editing, setEditing] = createSignal(false);
  const start = props.row.raw ?? "";
  const placeholder = () => (props.row.raw === null ? "Mixed: type to set for all" : `Add ${props.row.name.toLowerCase()}`);
  const finish = (input: HTMLInputElement, keep: boolean) => {
    setEditing(false);
    if (keep && input.value !== start) props.onSave(input.value);
  };
  return (
    <Show
      when={editing()}
      fallback={
        <button class="props-edit" title="Click to edit" onClick={() => setEditing(true)}>
          {props.row.value || <span class="muted">{placeholder()}</span>}
        </button>
      }
    >
      <input
        class="text-input props-edit-input"
        ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
        value={start}
        placeholder={placeholder()}
        spellcheck={false}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(e.currentTarget, true);
          else if (e.key === "Escape") {
            e.stopPropagation();
            finish(e.currentTarget, false);
          }
        }}
        onBlur={(e) => editing() && finish(e.currentTarget, true)}
      />
    </Show>
  );
}

/** One to five stars; clicking the current rating clears it. */
function Stars(props: { stars: number; mixed: boolean; onPick: (stars: number) => void }) {
  const [hover, setHover] = createSignal(0);
  return (
    <span class="props-stars" role="radiogroup" aria-label="Rating" onMouseLeave={() => setHover(0)}>
      <For each={[1, 2, 3, 4, 5]}>
        {(s) => (
          <button
            class="props-star"
            classList={{ on: (hover() || props.stars) >= s }}
            role="radio"
            aria-checked={props.stars === s}
            aria-label={`${s} star${s === 1 ? "" : "s"}`}
            onMouseEnter={() => setHover(s)}
            onClick={() => props.onPick(props.stars === s ? 0 : s)}
          >
            <MaterialIcon name="star" size={16} />
          </button>
        )}
      </For>
      <Show when={props.mixed}>
        <span class="muted small">Mixed</span>
      </Show>
    </span>
  );
}

/** On-demand checksums, with a box to paste an expected value and compare. */
function Checksums(props: { path: string }) {
  const [values, setValues] = createSignal<Partial<Record<ChecksumKind, string>>>({});
  const [busy, setBusy] = createSignal<ChecksumKind | null>(null);
  const [expected, setExpected] = createSignal("");
  const compute = async (kind: ChecksumKind) => {
    setBusy(kind);
    try {
      const v = await fileChecksum(props.path, kind);
      setValues((m) => ({ ...m, [kind]: v }));
    } catch (e) {
      ui.toast(`Couldn't calculate the checksum: ${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };
  const verdict = () => {
    const want = expected().trim().toLowerCase();
    if (!want) return null;
    const have = Object.values(values());
    if (have.length === 0) return "Calculate a checksum to compare";
    return have.includes(want) ? "Matches" : "Doesn't match";
  };
  return (
    <section class="props-card props-sums">
      <div class="props-sums-head">
        <h3 class="props-card-title">Checksums</h3>
        <span class="props-sum-buttons">
          <For each={CHECKSUMS}>
            {(c) => (
              <button class="btn small" disabled={busy() !== null} onClick={() => void compute(c.kind)}>
                {busy() === c.kind ? "Calculating…" : c.label}
              </button>
            )}
          </For>
        </span>
      </div>
      <For each={CHECKSUMS.filter((c) => values()[c.kind])}>
        {(c) => (
          <div class="props-sum">
            <span class="muted small">{c.label}</span>
            <code>{values()[c.kind]}</code>
            <button class="link-btn small" onClick={() => void copyText(values()[c.kind]!, "Checksum")}>
              Copy
            </button>
          </div>
        )}
      </For>
      <label class="props-compare">
        <span class="muted small">Compare with</span>
        <input class="text-input" spellcheck={false} placeholder="Paste a checksum from the download page" value={expected()} onInput={(e) => setExpected(e.currentTarget.value)} />
        <Show when={verdict()}>
          {(v) => <span classList={{ "props-match": v() === "Matches", "props-nomatch": v() === "Doesn't match", muted: v() !== "Matches" && v() !== "Doesn't match" }}>{v()}</span>}
        </Show>
      </label>
    </section>
  );
}
