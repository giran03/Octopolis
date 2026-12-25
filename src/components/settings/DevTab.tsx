// Dev-only settings tab (only mounted when `import.meta.env.DEV` is true).
// Provides safe simulators for update states, modals, toasts and local diagnostics.
import { openDataFolder, openLogFolder } from "../../lib/ipc";
import { describeStatus, type LatestRelease, type UpdateStatus } from "../../lib/update";
import { VERSION } from "../../lib/app";
import { settings } from "../../state/settings";
import { ui } from "../../state/ui";
import { updater } from "../../state/updater";
import { Section, SettingRow } from "./controls";

const MOCK_RELEASE: LatestRelease = {
  version: "9.9.9",
  tag: "v9.9.9",
  notes: "## What's new in 9.9.9 (Simulated)\n\n- Sample feature added for testing.\n- Fixed a simulated layout quirk.\n- Improved preview responsiveness.",
  htmlUrl: "https://example.com/releases/v9.9.9",
  installerName: "Octopolis_9.9.9_x64-setup.exe",
  installerUrl: "https://example.com/Octopolis_9.9.9_x64-setup.exe",
  sumsUrl: "https://example.com/SHA256SUMS",
  sha256: "0".repeat(64),
};

const MOCK_PATH = "C:\\Simulated\\Octopolis_9.9.9_x64-setup.exe";

const UPDATE_STATES: readonly { label: string; status: UpdateStatus }[] = [
  { label: "Idle", status: { kind: "idle" } },
  { label: "Checking…", status: { kind: "checking" } },
  { label: "Up to date", status: { kind: "up-to-date" } },
  { label: "Available", status: { kind: "available", release: MOCK_RELEASE } },
  { label: "Downloading…", status: { kind: "downloading", release: MOCK_RELEASE } },
  { label: "Ready", status: { kind: "ready", release: MOCK_RELEASE, path: MOCK_PATH } },
  { label: "Installing…", status: { kind: "installing", release: MOCK_RELEASE } },
  { label: "Failed (check)", status: { kind: "failed", message: "Simulated network timeout contacting GitHub Releases.", retry: "check" } },
  { label: "Failed (download)", status: { kind: "failed", message: "Simulated SHA-256 checksum mismatch.", retry: "download", release: MOCK_RELEASE } },
  { label: "Failed (install)", status: { kind: "failed", message: "Simulated installer exited with code 1.", retry: "install", release: MOCK_RELEASE, path: MOCK_PATH } },
  { label: "Unconfigured", status: { kind: "unconfigured" } },
];

export function DevTab() {
  const current = () => describeStatus(updater.status(), VERSION);
  const apply = (label: string, status: UpdateStatus) => {
    updater.simulateStatus(status);
    ui.toast(`Update state: ${label}`);
  };

  return (
    <>
      <Section title="Update simulator" note="Visible only in development mode. Forces the updater UI into any state without touching the network or disk.">
        <SettingRow label={`Current state: ${current().title}`} hint={current().detail}>
          <button class="btn small" onClick={() => ui.openSettings("updates")}>
            Open Updates tab
          </button>
        </SettingRow>
        <div class="srow srow-stack">
          <div class="srow-text">
            <div class="srow-label">Simulate status</div>
            <div class="srow-hint">Pick any state to preview in Settings → Updates</div>
          </div>
          <div class="dev-state-grid">
            {UPDATE_STATES.map((item) => {
              const active = () =>
                updater.status().kind === item.status.kind &&
                (item.status.kind !== "failed" || (updater.status() as { retry?: string }).retry === item.status.retry);
              return (
                <button class="btn small" classList={{ primary: active() }} onClick={() => apply(item.label, item.status)}>
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
        <SettingRow label="Reset last update check" hint={`Last check timestamp: ${settings.lastUpdateCheck() ? new Date(settings.lastUpdateCheck()).toLocaleString() : "Never"}`}>
          <button class="btn small" onClick={() => (settings.set({ lastUpdateCheck: 0 }), ui.toast("lastUpdateCheck reset to 0"))}>
            Reset timestamp
          </button>
        </SettingRow>
      </Section>

      <Section title="UI previews">
        <SettingRow label="Test toast notification" hint="Verify toast placement, animation and contrast">
          <button class="btn small" onClick={() => ui.toast("Simulated dev toast notification")}>
            Show toast
          </button>
        </SettingRow>
        <SettingRow label="What's new dialog" hint="Preview the post-update release notes popup with sample text">
          <button class="btn small" onClick={() => ui.setWhatsNewText(MOCK_RELEASE.notes)}>
            Preview dialog
          </button>
        </SettingRow>
        <SettingRow label="Free up space modal" hint="Launch the system cleanup scanner directly">
          <button class="btn small" onClick={() => (ui.closeSettings(), ui.setSystemCleanupOpen(true))}>
            Open modal
          </button>
        </SettingRow>
      </Section>

      <Section title="Diagnostics">
        <SettingRow label="Open log folder" hint="Inspect runtime and diagnostic logs">
          <button class="btn small" onClick={() => void openLogFolder().catch(() => ui.toast("Couldn't open log folder"))}>
            Open logs
          </button>
        </SettingRow>
        <SettingRow label="Open data folder" hint="Inspect persisted local app data and caches">
          <button class="btn small" onClick={() => void openDataFolder().catch(() => ui.toast("Couldn't open data folder"))}>
            Open data
          </button>
        </SettingRow>
      </Section>
    </>
  );
}
