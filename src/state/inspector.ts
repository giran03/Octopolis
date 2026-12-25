// Inspector panel layout state (width), remembered across launches.
import { createRoot, createSignal } from "solid-js";
import { clampInspectorWidth, DEFAULT_INSPECTOR_WIDTH } from "../lib/inspector";
import { loadJson, saveJson } from "./settings";

const KEY = "octopolis.inspector.v1";

interface InspectorState {
  width: number;
  wordWrap: boolean;
  showGitDiff: boolean;
}

const DEFAULTS: InspectorState = { width: DEFAULT_INSPECTOR_WIDTH, wordWrap: false, showGitDiff: true };

export const inspector = createRoot(() => {
  const saved = loadJson<Partial<InspectorState>>(KEY, {});
  /** Full-window preview (Shift+Space). */
  const [quickLook, setQuickLook] = createSignal(false);
  /** Keep the inspector locked onto the current file while browsing other folders. */
  const [pinned, setPinned] = createSignal(false);
  const [width, setWidthSignal] = createSignal(clampInspectorWidth(saved.width ?? DEFAULTS.width));
  const [wordWrap, setWordWrapSignal] = createSignal(Boolean(saved.wordWrap ?? DEFAULTS.wordWrap));
  const [showGitDiff, setShowGitDiffSignal] = createSignal(Boolean(saved.showGitDiff ?? DEFAULTS.showGitDiff));

  const persist = (nextWidth: number, nextWrap: boolean, nextGitDiff: boolean) => {
    saveJson(KEY, { width: nextWidth, wordWrap: nextWrap, showGitDiff: nextGitDiff });
  };

  const setWidth = (next: number, maxAvailable?: number) => {
    const clamped = clampInspectorWidth(next, maxAvailable);
    setWidthSignal(clamped);
    persist(clamped, wordWrap(), showGitDiff());
  };

  const toggleWordWrap = () => {
    const next = !wordWrap();
    setWordWrapSignal(next);
    persist(width(), next, showGitDiff());
  };

  const toggleGitDiff = () => {
    const next = !showGitDiff();
    setShowGitDiffSignal(next);
    persist(width(), wordWrap(), next);
  };

  return {
    width,
    setWidth,
    quickLook,
    setQuickLook,
    toggleQuickLook: () => setQuickLook((v) => !v),
    pinned,
    setPinned,
    togglePinned: () => setPinned((v) => !v),
    wordWrap,
    toggleWordWrap,
    showGitDiff,
    toggleGitDiff,
  };
});
