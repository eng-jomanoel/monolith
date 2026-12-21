import "./styles/theme.css";
import { MonolithLanClient } from "./api/lanClient";
import { renderLockdownScreen } from "./components/lockdownScreen";
import { renderPairingScreen } from "./components/pairingScreen";
import { evaluateEffectiveLockState } from "./state/lockEngine";
import { MobileLocalStore } from "./storage/localStore";
import type {
  LanSyncStatePayload,
  LocalBypassAuditEntry,
  OrientationLockMode,
  PairingConfig,
  TimelapseSessionRecord,
} from "./types";
import { escapeHtml, formatDuration, getLocalDateString, getLocalHHMM } from "./utils/html";

type ViewMode = "pairing" | "lockdown";

const SYNC_POLL_INTERVAL_MS = 20_000;
const OFFLINE_EVAL_INTERVAL_MS = 15_000;

const appRoot = document.querySelector<HTMLElement>("#app");
if (!appRoot) {
  throw new Error("Missing #app container.");
}

function renderFatalError(label: string, detail: unknown): void {
  if (!appRoot) return;
  const message =
    detail instanceof Error
      ? `${detail.name}: ${detail.message}`
      : String(detail ?? "Unknown runtime error");
  appRoot.innerHTML = `
    <main class="screen">
      <section class="card">
        <div class="pill pill-danger">${escapeHtml(label)}</div>
        <p class="hint mono">${escapeHtml(message)}</p>
      </section>
    </main>
  `;
}

window.addEventListener("error", (event) => {
  renderFatalError("RUNTIME ERROR", event.error ?? event.message);
});

window.addEventListener("unhandledrejection", (event) => {
  renderFatalError("UNHANDLED REJECTION", event.reason);
});

const store = new MobileLocalStore();

let pairingConfig: PairingConfig | null = store.getPairingConfig();
let cachedState: LanSyncStatePayload | null = store.getCachedState();
let viewMode: ViewMode = pairingConfig ? "lockdown" : "pairing";
let isOnline = false;
let syncError: string | null = null;
let lastSyncedAt: string | null = cachedState?.synced_at ?? null;
let activeReelStartMs: number | null = null;
let orientation: OrientationLockMode = "portrait";
let keepScreenOn = false;
let reelTimerTickId: number | null = null;

function applyNativeDeviceControls(): void {
  window.MonolithAndroid?.setKeepScreenOn(keepScreenOn);
  window.MonolithAndroid?.setOrientationLock(orientation);
}

function render(): void {
  if (!appRoot) return;

  if (viewMode === "pairing") {
    renderPairingScreen(appRoot, {
      initialConfig: pairingConfig,
      isOnline,
      lastError: syncError,
      onSavedAndSynced: (config: PairingConfig, state: LanSyncStatePayload) => {
        pairingConfig = config;
        cachedState = state;
        lastSyncedAt = state.synced_at || new Date().toISOString();
        isOnline = true;
        syncError = null;
        store.savePairingConfig(config);
        store.saveCachedState(state);
        viewMode = "lockdown";
        render();
      },
      onCancel: pairingConfig
        ? () => {
            viewMode = "lockdown";
            render();
          }
        : undefined,
    });
    return;
  }

  const now = new Date();
  const today = getLocalDateString(now);
  const nowHHMM = getLocalHHMM(now);
  const localBypassDate = store.getBypassDateForToday(today);
  const evaluation = evaluateEffectiveLockState(
    cachedState,
    today,
    nowHHMM,
    isOnline,
    localBypassDate
  );

  renderLockdownScreen(appRoot, {
    config: pairingConfig,
    cachedState,
    evaluation,
    isOnline,
    lastSyncedAt,
    syncError,
    timelapseSessions: store.getTimelapseSessions(),
    activeReelStartMs,
    orientation,
    keepScreenOn,
    onSyncNow: syncFromDesktop,
    onOpenPairing: () => {
      viewMode = "pairing";
      render();
    },
    onRecordBypass: (entry: LocalBypassAuditEntry) => {
      store.appendBypassAudit(entry);
      render();
    },
    onStartReelSession: () => {
      activeReelStartMs = Date.now();
      startReelTimerDisplay();
      render();
    },
    onStopReelSession: () => {
      if (activeReelStartMs !== null) {
        const endMs = Date.now();
        const durationSeconds = Math.max(
          1,
          Math.floor((endMs - activeReelStartMs) / 1000)
        );
        const record: TimelapseSessionRecord = {
          id: `reel-${endMs}`,
          date: getLocalDateString(new Date(endMs)),
          started_at: new Date(activeReelStartMs).toISOString(),
          ended_at: new Date(endMs).toISOString(),
          duration_seconds: durationSeconds,
          orientation,
          keep_screen_on: keepScreenOn,
          notes: "Movies/MonolithReels/",
        };
        store.appendTimelapseSession(record);
      }
      activeReelStartMs = null;
      stopReelTimerDisplay();
      render();
    },
    onToggleKeepScreenOn: (enabled: boolean) => {
      keepScreenOn = enabled;
      window.MonolithAndroid?.setKeepScreenOn(enabled);
      render();
    },
    onOrientationChange: (mode: OrientationLockMode) => {
      orientation = mode;
      window.MonolithAndroid?.setOrientationLock(mode);
      render();
    },
  });
}

function startReelTimerDisplay(): void {
  stopReelTimerDisplay();
  reelTimerTickId = window.setInterval(() => {
    if (activeReelStartMs === null) return;
    const timerEl = document.querySelector<HTMLDivElement>("#reel-timer");
    if (timerEl) {
      const elapsed = Math.max(
        0,
        Math.floor((Date.now() - activeReelStartMs) / 1000)
      );
      timerEl.textContent = formatDuration(elapsed);
    }
  }, 1000);
}

function stopReelTimerDisplay(): void {
  if (reelTimerTickId !== null) {
    window.clearInterval(reelTimerTickId);
    reelTimerTickId = null;
  }
}

async function syncFromDesktop(): Promise<void> {
  if (!pairingConfig) {
    isOnline = false;
    render();
    return;
  }

  try {
    const client = new MonolithLanClient(pairingConfig);
    const state = await client.fetchState();
    cachedState = state;
    lastSyncedAt = state.synced_at || new Date().toISOString();
    isOnline = true;
    syncError = null;
    store.saveCachedState(state);
  } catch (err) {
    isOnline = false;
    syncError =
      err instanceof Error
        ? `Offline fallback active (${err.message})`
        : "Offline fallback active.";
  }

  if (viewMode === "lockdown") {
    render();
  }
}

applyNativeDeviceControls();
render();

if (pairingConfig) {
  void syncFromDesktop();
}

window.setInterval(() => {
  if (pairingConfig && viewMode === "lockdown") {
    void syncFromDesktop();
  }
}, SYNC_POLL_INTERVAL_MS);

window.setInterval(() => {
  if (viewMode === "lockdown") {
    render();
  }
}, OFFLINE_EVAL_INTERVAL_MS);
