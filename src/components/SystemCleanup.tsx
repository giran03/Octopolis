// Free up space: system caches, Windows leftovers and the Recycle Bin that are safe to delete.
import { listen } from "@tauri-apps/api/event";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { formatSize } from "../lib/format";
import { errorText, listDrives, openExternal, systemCleanupCancel, systemCleanupRun, systemCleanupScan, type SystemCleanupCategory, type SystemCleanupResult } from "../lib/ipc";
import { groupProjectsByRoot, type ProjectGroup } from "../lib/projectGroups";
import { ui } from "../state/ui";
import { workspace } from "../state/workspace";
import { Checkbox } from "./Checkbox";
import { IconMop } from "./Icons";

type Group = SystemCleanupCategory["group"];
const GROUPS: readonly { id: Group; title: string; note: string }[] = [
  { id: "safe", title: "Safe to delete", note: "Programs and Windows rebuild these on their own." },
  { id: "recycle", title: "Recycle Bin", note: "Deleted for good, so you can't restore these afterwards." },
  { id: "browsers", title: "Browsers", note: "Page caches only. Sign-ins, history and bookmarks stay." },
  { id: "developer", title: "Developer caches", note: "Downloaded again or rebuilt next time, so the first build is slower." },
  { id: "windows", title: "Windows", note: "Needs administrator rights. Windows asks once for all of these." },
];

/** The last scan, shown at once on the next open while a fresh one runs. */
let lastScan: SystemCleanupCategory[] = [];

export function SystemCleanup() {
  const [cats, setCats] = createSignal<SystemCleanupCategory[]>(lastScan);
  const [scanning, setScanning] = createSignal(true);
  const [scanProgress, setScanProgress] = createSignal<{ done: number; total: number; last: string } | null>(null);
  const [checkedIds, setCheckedIds] = createSignal<ReadonlySet<string>>(new Set());
  const [error, setError] = createSignal<string | null>(null);
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());
  const [selectedProjects, setSelectedProjects] = createSignal<ReadonlySet<string>>(new Set());
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const [openGroups, setOpenGroups] = createSignal<ReadonlySet<string>>(new Set());
  const [projectFilter, setProjectFilter] = createSignal("");
  const [showAllProjects, setShowAllProjects] = createSignal(false);
  const [confirming, setConfirming] = createSignal(false);
  const [running, setRunning] = createSignal(false);
  const [result, setResult] = createSignal<SystemCleanupResult | null>(null);
  const [free, setFree] = createSignal<{ before: number; after: number | null } | null>(null);

  let unlisten: (() => void) | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    unlisten?.();
    void systemCleanupCancel().catch(() => undefined);
  });

  const systemFree = async () => {
    const drives = await listDrives().catch(() => []);
    return (drives.find((d) => d.root.toUpperCase().startsWith("C:")) ?? drives.find((d) => d.kind === "fixed"))?.freeBytes ?? null;
  };

  const scan = async (keepResult = false) => {
    setScanning(true);
    setScanProgress(null);
    setCheckedIds(new Set<string>());
    setError(null);
    if (!keepResult) setResult(null);

    const streamed = new Map<string, SystemCleanupCategory>();
    if (!unlisten) {
      try {
        const stop = await listen<{ done: number; total: number; category: SystemCleanupCategory }>("syscleanup:progress", (e) => {
          if (disposed) return;
          const { done, total, category } = e.payload;
          setScanProgress({ done, total, last: category.label });
          setCheckedIds((prev) => {
            if (prev.has(category.id)) return prev;
            const next = new Set(prev);
            next.add(category.id);
            return next;
          });
          if (lastScan.length === 0) {
            streamed.set(category.id, category);
            setCats([...streamed.values()]);
            if (category.group === "safe" && category.bytes > 0) {
              setPicked((prev) => new Set([...prev, category.id]));
            }
          }
        });
        if (disposed) stop();
        else unlisten = stop;
      } catch {
        // Non-Tauri environment fallback; final invoke result still populates everything.
      }
    }

    try {
      const found = await systemCleanupScan();
      if (disposed) return;
      lastScan = found;
      setCats(found);
      // Only the always-safe group starts ticked; clear previous project selections.
      setPicked(new Set(found.filter((c) => c.group === "safe" && c.bytes > 0).map((c) => c.id)));
      setSelectedProjects(new Set<string>());
    } catch (e) {
      if (!disposed && errorText(e) !== "cancelled") setError(errorText(e));
    } finally {
      if (!disposed) {
        setScanning(false);
        setScanProgress(null);
      }
    }
  };
  void scan();

  const byId = createMemo(() => new Map(cats().map((c) => [c.id, c])));
  const projectStats = createMemo(() => {
    const sel = selectedProjects();
    const map = new Map<string, { total: number; count: number; bytes: number }>();
    for (const c of cats()) {
      const list = c.projects;
      if (!list || list.length === 0) continue;
      let count = 0;
      let bytes = 0;
      for (const p of list) {
        if (sel.has(p.path)) {
          count++;
          bytes += p.bytes;
        }
      }
      map.set(c.id, { total: list.length, count, bytes });
    }
    return map;
  });
  const projectsOf = (c: SystemCleanupCategory) => c.projects ?? [];
  const isParentChecked = (c: SystemCleanupCategory) => {
    const st = projectStats().get(c.id);
    if (!st) return picked().has(c.id);
    return st.count > 0 && st.count === st.total;
  };
  const isParentIndeterminate = (c: SystemCleanupCategory) => {
    const st = projectStats().get(c.id);
    if (!st) return false;
    return st.count > 0 && st.count < st.total;
  };
  const selectable = (c: SystemCleanupCategory) => !c.reportOnly && (c.action || c.bytes > 0);
  const selectedBytesFor = (c: SystemCleanupCategory) => {
    const st = projectStats().get(c.id);
    if (!st) return picked().has(c.id) ? c.bytes : 0;
    return st.bytes;
  };
  const chosen = () =>
    cats().filter((c) => {
      const st = projectStats().get(c.id);
      if (st) return st.count > 0;
      return picked().has(c.id);
    });
  const pickedBytes = () => chosen().reduce((s, c) => s + selectedBytesFor(c), 0);
  const selectedProjectPaths = () => [...selectedProjects()];
  const reclaimable = () => cats().filter((c) => !c.reportOnly && !c.action).reduce((s, c) => s + c.bytes, 0);
  const maxBytes = createMemo(() => Math.max(1, ...cats().filter((c) => !c.action).map((c) => c.bytes)));
  const isChecking = (id: string) => scanning() && !checkedIds().has(id);
  const scanPct = () => {
    const p = scanProgress();
    if (!p || p.total <= 0) return null;
    return Math.min(100, Math.round((p.done / p.total) * 100));
  };
  const needsAdmin = () => chosen().some((c) => c.admin);
  const includesBin = () => picked().has("recycle-bin");

  const flip = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };
  const toggleCategory = (c: SystemCleanupCategory) => {
    const list = projectsOf(c);
    if (list.length === 0) {
      setPicked((s) => flip(s, c.id));
      return;
    }
    const st = projectStats().get(c.id);
    const allSelected = !!st && st.count === st.total;
    setSelectedProjects((prev) => {
      const next = new Set(prev);
      for (const p of list) {
        if (allSelected) next.delete(p.path);
        else next.add(p.path);
      }
      return next;
    });
    setPicked((prev) => {
      const next = new Set(prev);
      if (allSelected) next.delete(c.id);
      else next.add(c.id);
      return next;
    });
  };
  const toggleGroup = (cat: SystemCleanupCategory, g: ProjectGroup) => {
    const allChecked = g.items.every((p) => selectedProjects().has(p.path));
    setSelectedProjects((prev) => {
      const next = new Set(prev);
      for (const p of g.items) {
        if (allChecked) next.delete(p.path);
        else next.add(p.path);
      }
      const totalSelected = projectsOf(cat).filter((p) => next.has(p.path)).length;
      setPicked((p) => {
        const out = new Set(p);
        if (totalSelected > 0) out.add(cat.id);
        else out.delete(cat.id);
        return out;
      });
      return next;
    });
  };
  const toggleProject = (cat: SystemCleanupCategory, path: string) => {
    setSelectedProjects((prev) => {
      const next = flip(prev, path);
      const count = projectsOf(cat).filter((p) => next.has(p.path)).length;
      setPicked((p) => {
        const out = new Set(p);
        if (count > 0) out.add(cat.id);
        else out.delete(cat.id);
        return out;
      });
      return next;
    });
  };
  const groupSelect = (group: Group, on: boolean) => {
    const targets = cats().filter((c) => c.group === group && selectable(c));
    setPicked((s) => {
      const next = new Set(s);
      for (const c of targets) {
        if (on) next.add(c.id);
        else next.delete(c.id);
      }
      return next;
    });
    setSelectedProjects((prev) => {
      const next = new Set(prev);
      for (const c of targets) {
        for (const p of projectsOf(c)) {
          if (on) next.add(p.path);
          else next.delete(p.path);
        }
      }
      return next;
    });
  };

  const run = async () => {
    setConfirming(false);
    setRunning(true);
    setError(null);
    try {
      const before = await systemFree();
      const catIds = [...picked()].filter((id) => (byId().get(id)?.projects?.length ?? 0) === 0);
      const r = await systemCleanupRun(catIds, selectedProjectPaths());
      setResult(r);
      const after = await systemFree();
      setFree(before !== null ? { before, after } : null);
      await scan(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(false);
    }
  };

  const showFolder = (path: string) => {
    ui.setSystemCleanupOpen(false);
    void workspace.activeTab()?.navigate(path);
  };
  const close = () => ui.setSystemCleanupOpen(false);
  const busy = () => scanning() || running();

  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && !running() && close()}>
      <div
        class="dialog bin-dialog dupes-dialog sc-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sc-title"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" && !running()) close();
        }}
      >
        <div
          class="sc-progress"
          classList={{ on: busy(), det: scanning() && scanPct() !== null }}
          role="progressbar"
          aria-valuenow={scanning() && scanPct() !== null ? scanPct()! : undefined}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={running() ? "Cleaning" : "Measuring"}
          aria-hidden={!busy()}
        >
          <span style={scanning() && scanPct() !== null ? { width: `${scanPct()}%` } : undefined} />
        </div>
        <div class="bin-head sc-head">
          <h2 id="sc-title" class="sc-title">
            <IconMop size={18} class={busy() ? "sc-mop busy" : "sc-mop"} /> Free up space
          </h2>
          <span class="sc-head-status muted small">
            <Show when={scanning()}>
              <span class="sc-spinner" aria-hidden="true" />
              <span>Searching…</span>
            </Show>
            <Show when={running()}>
              <span class="sc-spinner" aria-hidden="true" />
              <span>Cleaning…</span>
            </Show>
          </span>
          <span class="muted small sc-head-right">
            <Show when={!scanning()} fallback={scanProgress() ? `${scanProgress()!.done} / ${scanProgress()!.total} scanned · ${formatSize(reclaimable())}` : "Measuring…"}>
              {formatSize(reclaimable())} can be cleaned
            </Show>
          </span>
        </div>

        <Show when={error()}>{(e) => <p class="error-text">{e()}</p>}</Show>
        <Show when={result()}>
          {(r) => (
            <div class="sc-result" role="status">
              <strong>Freed {formatSize(r().freedBytes)}</strong>
              <Show when={free()?.after != null}>
                <span class="muted small"> · free space on the system drive: {formatSize(free()!.before)} → {formatSize(free()!.after!)}</span>
              </Show>
              <Show when={r().skippedFiles > 0}>
                <div class="muted small">{r().skippedFiles} file{r().skippedFiles === 1 ? " was" : "s were"} in use or too new, and left alone.</div>
              </Show>
              <For each={r().errors}>{(m) => <div class="error-text small">{m}</div>}</For>
            </div>
          )}
        </Show>

        <div class="sc-body" classList={{ busy: running() }} aria-busy={busy()}>
          <Show when={scanning() && scanProgress()}>
            {(p) => (
              <div class="sc-scan-status small muted">
                <span class="sc-scan-label">Checked {p().last} ({p().done} of {p().total})</span>
                <button class="link-btn" onClick={() => void systemCleanupCancel()}>Stop</button>
              </div>
            )}
          </Show>
          <Show when={scanning() && cats().length === 0}>
            <p class="muted">Looking for caches and leftovers… <button class="link-btn" onClick={() => void systemCleanupCancel()}>Stop</button></p>
            <For each={[4, 3, 5]}>
              {(rows) => (
                <div class="bin-list sc-list sc-skel" aria-hidden="true">
                  <For each={Array.from({ length: rows })}>
                    {() => (
                      <div class="sc-skel-row">
                        <span class="sc-skel-box" />
                        <span class="sc-skel-lines">
                          <span class="sc-skel-bar" />
                          <span class="sc-skel-bar short" />
                        </span>
                        <span class="sc-skel-bar size" />
                      </div>
                    )}
                  </For>
                </div>
              )}
            </For>
          </Show>
          <For each={GROUPS}>
            {(g) => {
              const rows = () => cats().filter((c) => c.group === g.id && (c.bytes > 0 || c.action || c.reportOnly));
              return (
                <Show when={rows().length > 0}>
                  <section class="sc-group">
                    <div class="dupes-summary small">
                      <span>
                        <strong>{g.title}</strong> <span class="muted">· {g.note}</span>
                      </span>
                      <span class="dupes-picks">
                        <button class="link-btn" disabled={busy()} onClick={() => groupSelect(g.id, true)}>Select all</button>
                        <button class="link-btn" disabled={busy()} onClick={() => groupSelect(g.id, false)}>None</button>
                      </span>
                    </div>
                    <div class="bin-list sc-list">
                      <For each={rows()}>
                        {(c) => (
                          <div class="sc-item" classList={{ checking: isChecking(c.id) }}>
                            <label class="sc-row" classList={{ off: !selectable(c) }}>
                              <Checkbox
                                disabled={!selectable(c) || busy()}
                                checked={isParentChecked(c)}
                                indeterminate={isParentIndeterminate(c)}
                                onChange={() => toggleCategory(c)}
                              />
                              <span class="bin-names">
                                <span class="bin-name">
                                  {c.label}
                                  <Show when={c.admin}>
                                    <span class="sc-tag" title="Windows asks for administrator rights">Admin</span>
                                  </Show>
                                  <Show when={isChecking(c.id)}>
                                    <span class="sc-row-dots" aria-label="Searching">
                                      <span /><span /><span />
                                    </span>
                                  </Show>
                                </span>
                                <span class="muted small sc-note">{c.note}</span>
                              </span>
                              <span class="muted small bin-meta sc-meta-wrap">
                                <Show when={isChecking(c.id)}>
                                  <span class="sc-spinner" aria-hidden="true" />
                                </Show>
                                <span>
                                  {c.action
                                    ? "Size unknown"
                                    : isChecking(c.id)
                                      ? "Scanning…"
                                      : isParentIndeterminate(c)
                                        ? `${formatSize(selectedBytesFor(c))} of ${formatSize(c.bytes)}`
                                        : formatSize(c.bytes)}
                                </span>
                              </span>
                            </label>
                            <Show
                              when={!isChecking(c.id)}
                              fallback={
                                <span class="sc-size-bar scanning" aria-hidden="true">
                                  <span />
                                </span>
                              }
                            >
                              <Show when={!c.action && c.bytes > 0}>
                                <span class="sc-size-bar" aria-hidden="true">
                                  <span style={{ width: `${Math.max(2, (c.bytes / maxBytes()) * 100)}%` }} />
                                </span>
                              </Show>
                            </Show>
                            <Show when={c.reportOnly}>
                              <div class="sc-extra">
                                <button class="link-btn" onClick={() => void openExternal("ms-settings:storagesense").catch((e) => setError(errorText(e)))}>
                                  Open Windows Storage settings
                                </button>
                              </div>
                            </Show>
                            <Show when={projectsOf(c).length > 0}>
                              <div class="sc-extra">
                                <button class="link-btn" onClick={() => setOpen((s) => flip(s, c.id))}>
                                  {open().has(c.id) ? "Hide" : "Show"} projects ({projectStats().get(c.id)?.count ?? 0}/{projectsOf(c).length}) · {c.files.toLocaleString()} file{c.files === 1 ? "" : "s"}
                                </button>
                                <Show when={open().has(c.id)}>
                                  {(() => {
                                    const grouped = createMemo(() => groupProjectsByRoot(projectsOf(c)));
                                    const filtered = () => {
                                      const q = projectFilter().trim().toLowerCase();
                                      const list = grouped();
                                      if (!q) return list;
                                      return list.filter(
                                        (g) =>
                                          g.name.toLowerCase().includes(q) ||
                                          g.rootPath.toLowerCase().includes(q) ||
                                          g.kinds.some((k) => k.toLowerCase().includes(q)) ||
                                          g.items.some((i) => i.relPath.toLowerCase().includes(q)),
                                      );
                                    };
                                    const visible = () => (showAllProjects() || projectFilter().trim() ? filtered() : filtered().slice(0, 80));
                                    return (
                                      <div class="sc-projects-list" role="group" aria-label="Detected project folders">
                                        <Show when={grouped().length > 10}>
                                          <input
                                            class="sc-project-filter"
                                            type="text"
                                            placeholder={`Filter ${grouped().length.toLocaleString()} projects (name, stack, path)…`}
                                            aria-label="Filter detected projects"
                                            spellcheck={false}
                                            value={projectFilter()}
                                            onInput={(e) => setProjectFilter(e.currentTarget.value)}
                                          />
                                        </Show>
                                        <For each={visible()}>
                                          {(g) => {
                                            const gStats = createMemo(() => {
                                              const sel = selectedProjects();
                                              let count = 0;
                                              let bytes = 0;
                                              for (const i of g.items) {
                                                if (sel.has(i.path)) {
                                                  count++;
                                                  bytes += i.bytes;
                                                }
                                              }
                                              return { count, bytes };
                                            });
                                            const gChecked = () => gStats().count === g.items.length;
                                            const gIndeterminate = () => gStats().count > 0 && gStats().count < g.items.length;
                                            const expanded = () => openGroups().has(g.key);
                                            return (
                                              <Show
                                                when={g.items.length > 1}
                                                fallback={
                                                  <div class="sc-project-row">
                                                    <label class="sc-project-check">
                                                      <Checkbox
                                                        disabled={busy()}
                                                        checked={selectedProjects().has(g.items[0].path)}
                                                        onChange={() => toggleProject(c, g.items[0].path)}
                                                      />
                                                    </label>
                                                    <span class="sc-project-info">
                                                      <span class="sc-project-title">
                                                        <span class="sc-project-name">{g.name}</span>
                                                        <span class="sc-kind-tag">{g.items[0].kind}</span>
                                                      </span>
                                                      <button class="link-btn sc-project-path" title="Open this folder" onClick={() => showFolder(g.items[0].path)}>
                                                        {g.items[0].path}
                                                      </button>
                                                    </span>
                                                    <span class="muted small num sc-project-size">{formatSize(g.items[0].bytes)}</span>
                                                  </div>
                                                }
                                              >
                                                <div class="sc-project-group">
                                                  <div class="sc-project-row">
                                                    <label class="sc-project-check">
                                                      <Checkbox
                                                        disabled={busy()}
                                                        checked={gChecked()}
                                                        indeterminate={gIndeterminate()}
                                                        onChange={() => toggleGroup(c, g)}
                                                      />
                                                    </label>
                                                    <span class="sc-project-info">
                                                      <span class="sc-project-title">
                                                        <button
                                                          class="sc-group-toggle"
                                                          aria-expanded={expanded()}
                                                          onClick={() => setOpenGroups((s) => flip(s, g.key))}
                                                        >
                                                          <span class="sc-group-caret">{expanded() ? "▾" : "▸"}</span>
                                                          <span class="sc-project-name">{g.name}</span>
                                                        </button>
                                                        <For each={g.kinds}>{(k) => <span class="sc-kind-tag">{k}</span>}</For>
                                                        <span class="muted small sc-group-count">
                                                          {gStats().count}/{g.items.length}
                                                        </span>
                                                      </span>
                                                      <button class="link-btn sc-project-path" title="Open project folder" onClick={() => showFolder(g.rootPath)}>
                                                        {g.rootPath}
                                                      </button>
                                                    </span>
                                                    <span class="muted small num sc-project-size">
                                                      {gIndeterminate() ? `${formatSize(gStats().bytes)} of ${formatSize(g.totalBytes)}` : formatSize(g.totalBytes)}
                                                    </span>
                                                  </div>
                                                  <Show when={expanded()}>
                                                    <div class="sc-project-children">
                                                      <For each={g.items}>
                                                        {(item) => (
                                                          <div class="sc-project-row sc-project-child">
                                                            <label class="sc-project-check">
                                                              <Checkbox
                                                                disabled={busy()}
                                                                checked={selectedProjects().has(item.path)}
                                                                onChange={() => toggleProject(c, item.path)}
                                                              />
                                                            </label>
                                                            <span class="sc-project-info">
                                                              <span class="sc-project-title">
                                                                <button class="link-btn sc-project-rel" title="Open this folder" onClick={() => showFolder(item.path)}>
                                                                  {item.relPath}
                                                                </button>
                                                                <span class="sc-kind-tag">{item.kind}</span>
                                                              </span>
                                                            </span>
                                                            <span class="muted small num sc-project-size">{formatSize(item.bytes)}</span>
                                                          </div>
                                                        )}
                                                      </For>
                                                    </div>
                                                  </Show>
                                                </div>
                                              </Show>
                                            );
                                          }}
                                        </For>
                                        <Show when={!showAllProjects() && !projectFilter().trim() && filtered().length > 80}>
                                          <button class="link-btn sc-show-more" onClick={() => setShowAllProjects(true)}>
                                            Show all {filtered().length.toLocaleString()} projects
                                          </button>
                                        </Show>
                                      </div>
                                    );
                                  })()}
                                </Show>
                              </div>
                            </Show>
                            <Show when={c.folders.length > 0}>
                              <div class="sc-extra">
                                <button class="link-btn" onClick={() => setOpen((s) => flip(s, c.id))}>
                                  {open().has(c.id) ? "Hide" : "Show"} folders ({c.folders.length}) · {c.files.toLocaleString()} file{c.files === 1 ? "" : "s"}
                                </button>
                                <Show when={open().has(c.id)}>
                                  <For each={c.folders}>
                                    {(f) => (
                                      <button class="link-btn sc-folder" title="Open this folder" onClick={() => showFolder(f)}>
                                        {f}
                                      </button>
                                    )}
                                  </For>
                                </Show>
                              </div>
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </section>
                </Show>
              );
            }}
          </For>
          <Show when={!scanning() && !error() && cats().every((c) => c.bytes === 0 && !c.action)}>
            <p class="muted bin-empty">Nothing to clean right now.</p>
          </Show>
        </div>

        <Show when={confirming()}>
          <div class="setting-note" role="alertdialog" aria-label="Confirm cleanup">
            <p>
              Delete {chosen().length} categor{chosen().length === 1 ? "y" : "ies"} ({formatSize(pickedBytes())})? This can't be undone.
              <Show when={includesBin()}> The Recycle Bin will be emptied for good.</Show>
              <Show when={needsAdmin()}> Windows will ask for administrator rights next.</Show>
            </p>
            <div class="dialog-actions">
              <button class="btn" onClick={() => setConfirming(false)}>Cancel</button>
              <button class="btn primary" onClick={() => void run()}>Delete</button>
            </div>
          </div>
        </Show>

        <div class="dialog-actions bin-actions">
          <span class="muted small">
            <Show when={running()} fallback={chosen().length ? `${chosen().length} selected · ${formatSize(pickedBytes())}` : ""}>
              Cleaning… this can take a minute
            </Show>
          </span>
          <span class="bin-spacer" />
          <button class="btn" disabled={busy()} onClick={() => void scan()}>Scan again</button>
          <button class="btn" disabled={running()} onClick={close}>Close</button>
          <button class="btn primary" disabled={busy() || chosen().length === 0 || confirming()} onClick={() => setConfirming(true)}>
            {scanning() ? "Scanning…" : running() ? "Cleaning…" : "Clean up"}
          </button>
        </div>
      </div>
    </div>
  );
}
