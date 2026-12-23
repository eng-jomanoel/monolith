import { MonolithLanClient } from "../api/lanClient";
import {
  validateAttachmentCandidate,
  validateBypassPhrase,
} from "../state/lockEngine";
import {
  EMERGENCY_BYPASS_PHRASE,
  type LanSyncStatePayload,
  type LocalBypassAuditEntry,
  type MobileLockEvaluation,
  type OrientationLockMode,
  type PairingConfig,
  type TimelapseSessionRecord,
} from "../types";
import {
  escapeHtml,
  formatBytes,
  formatDuration,
  getLocalDateString,
} from "../utils/html";

export interface LockdownScreenProps {
  config: PairingConfig | null;
  cachedState: LanSyncStatePayload | null;
  evaluation: MobileLockEvaluation;
  isOnline: boolean;
  lastSyncedAt: string | null;
  syncError: string | null;
  timelapseSessions: TimelapseSessionRecord[];
  activeReelStartMs: number | null;
  orientation: OrientationLockMode;
  keepScreenOn: boolean;
  onSyncNow: () => Promise<void>;
  onOpenPairing: () => void;
  onRecordBypass: (entry: LocalBypassAuditEntry) => void;
  onStartReelSession: () => void;
  onStopReelSession: () => void;
  onToggleKeepScreenOn: (enabled: boolean) => void;
  onOrientationChange: (mode: OrientationLockMode) => void;
}

function getReasonLabel(reason: MobileLockEvaluation["reason"]): {
  headline: string;
  detail: string;
  bannerClass: string;
  badgeClass: string;
} {
  switch (reason) {
    case "DESKTOP_LOCK_ACTIVE":
      return {
        headline: "Study Lock Active",
        detail:
          "Active desktop study session synced. Emergency calls, SMS, alarms, and camera remain available.",
        bannerClass: "status-banner locked",
        badgeClass: "badge badge-error",
      };
    case "OFFLINE_DEADLINE_ENFORCED":
      return {
        headline: "Deadline Enforced",
        detail:
          "Past daily deadline without DONE status. Local offline fallback stays active until DONE or bypass.",
        bannerClass: "status-banner locked",
        badgeClass: "badge badge-error",
      };
    case "SOFT_WARNING":
      return {
        headline: "Deadline Approaching",
        detail:
          "Soft warning window active. Start or complete today's study session before the deadline.",
        bannerClass: "status-banner warn",
        badgeClass: "badge badge-warn",
      };
    case "SCHEDULED_REST":
      return {
        headline: "Rest day",
        detail: "No deadline today. Study is optional.",
        bannerClass: "status-banner done",
        badgeClass: "badge badge-done",
      };
    case "DESKTOP_EXEMPT":
      return {
        headline: "Desktop Lock Cleared",
        detail: "Today's desktop exemption is active.",
        bannerClass: "status-banner done",
        badgeClass: "badge badge-done",
      };
    case "SESSION_DONE":
      return {
        headline: "Session Completed",
        detail: "Today's study session is marked DONE. Companion lock is cleared.",
        bannerClass: "status-banner done",
        badgeClass: "badge badge-done",
      };
    case "LOCAL_BYPASS":
      return {
        headline: "Emergency Bypass Active",
        detail: "Local bypass logged for today's date only. Resets automatically tomorrow.",
        bannerClass: "status-banner warn",
        badgeClass: "badge badge-warn",
      };
    case "UNLOCKED":
      return {
        headline: "Unlocked",
        detail: "Before daily deadline. Required allowlist tools remain ready at all times.",
        bannerClass: "status-banner",
        badgeClass: "badge badge-accent",
      };
  }
}

function openDialer(): void {
  if (window.MonolithAndroid?.openDialer) {
    window.MonolithAndroid.openDialer();
  } else {
    window.location.href = "tel:";
  }
}

function openSms(): void {
  if (window.MonolithAndroid?.openSms) {
    window.MonolithAndroid.openSms();
  } else {
    window.location.href = "sms:";
  }
}

function openAlarms(): void {
  if (window.MonolithAndroid?.openAlarms) {
    window.MonolithAndroid.openAlarms();
  }
}

function openVideoRecorder(): void {
  if (window.MonolithAndroid?.openVideoRecorder) {
    window.MonolithAndroid.openVideoRecorder();
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIndex = result.indexOf(",");
      if (commaIndex === -1) {
        reject(new Error("Could not encode selected image."));
        return;
      }
      resolve(result.slice(commaIndex + 1));
    };
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.readAsDataURL(file);
  });
}

export function renderLockdownScreen(
  container: HTMLElement,
  props: LockdownScreenProps
): void {
  const { evaluation, cachedState } = props;
  const info = getReasonLabel(evaluation.reason);
  const course =
    cachedState && !evaluation.rollover_reset ? cachedState.course : "—";
  const mode =
    cachedState && !evaluation.rollover_reset ? cachedState.mode : "—";
  const activeElapsedSec =
    props.activeReelStartMs !== null
      ? Math.max(0, Math.floor((Date.now() - props.activeReelStartMs) / 1000))
      : 0;

  const recentLogsHtml = props.timelapseSessions.length
    ? props.timelapseSessions
        .slice(0, 6)
        .map(
          (rec) => `
          <li>
            <span>
              <strong class="mono">${escapeHtml(rec.date)}</strong>
              <span class="muted"> · ${escapeHtml(rec.orientation)}</span>
            </span>
            <span class="mono">${escapeHtml(formatDuration(rec.duration_seconds))}</span>
          </li>`
        )
        .join("")
    : `<li class="muted">No timelapse sessions recorded yet.</li>`;

  // Patch live values without detaching the camera input, keyboard, modal,
  // orientation selector or their event handlers.
  const banner = container.querySelector<HTMLElement>(".status-banner");
  if (banner) {
    const connection = container.querySelector<HTMLElement>(".topbar .badge")!;
    connection.className = props.isOnline ? "badge badge-done" : "badge badge-warn";
    connection.textContent = props.isOnline ? "ONLINE" : "OFFLINE";
    banner.className = info.bannerClass;
    const badge = banner.querySelector<HTMLElement>(".badge")!;
    badge.className = info.badgeClass;
    badge.textContent = evaluation.reason;
    banner.querySelector(".status-headline")!.textContent = info.headline;
    banner.querySelector(".status-meta")!.textContent = info.detail;
    banner.querySelectorAll(".feedback").forEach(el => el.remove());
    for (const [text, style] of [
      [props.syncError, "feedback warn"],
      [evaluation.rollover_reset ? "New day detected. Previous day status cleared with zero rollover debt." : "", "feedback"],
    ] as const) {
      if (!text) continue;
      const note = document.createElement("div");
      note.className = style;
      note.textContent = text;
      banner.append(note);
    }
    const values = [evaluation.effective_date, evaluation.effective_status, course, mode,
      evaluation.soft_warning_time, evaluation.deadline_time];
    container.querySelectorAll(".kv-grid .kv-value").forEach((el, i) => {
      el.textContent = values[i];
    });
    container.querySelector("#last-sync")!.textContent = props.lastSyncedAt ?? "never";
    const reel = container.querySelector<HTMLButtonElement>("#btn-toggle-reel-timer")!;
    const active = props.activeReelStartMs !== null;
    reel.classList.toggle("btn-done", active);
    reel.textContent = active ? "Stop & Log Timer" : "Start Session Timer";
    container.querySelector("#reel-timer")!.textContent = formatDuration(activeElapsedSec);
    const logs = container.querySelector(".session-log")!;
    if (logs.innerHTML !== recentLogsHtml) logs.innerHTML = recentLogsHtml;
    const date = container.querySelector("#bypass-date")!;
    if (date.textContent !== evaluation.effective_date) {
      date.textContent = evaluation.effective_date;
      container.querySelector<HTMLButtonElement>("#btn-cancel-bypass")!.click();
    }
    return;
  }

  container.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <h1 class="brand-title">Monolith</h1>
        <span class="brand-sub">Samsung Galaxy A36 · Study Companion</span>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <span class="badge ${props.isOnline ? "badge-done" : "badge-warn"}">
          ${props.isOnline ? "ONLINE" : "OFFLINE"}
        </span>
        <button id="btn-open-pairing" type="button" class="btn btn-compact">Pair</button>
      </div>
    </header>

    <section class="${info.bannerClass}">
      <div class="section-header">
        <span class="${info.badgeClass}">${escapeHtml(evaluation.reason)}</span>
        <button id="btn-sync-now" type="button" class="btn btn-compact">Sync</button>
      </div>
      <h2 class="status-headline">${escapeHtml(info.headline)}</h2>
      <p class="status-meta">${escapeHtml(info.detail)}</p>
      ${
        props.syncError
          ? `<div class="feedback warn">${escapeHtml(props.syncError)}</div>`
          : ""
      }
      ${
        evaluation.rollover_reset
          ? `<div class="feedback">New day detected. Previous day status cleared with zero rollover debt.</div>`
          : ""
      }
    </section>

    <section class="card">
      <h2 class="card-title">Today's Study State</h2>
      <div class="kv-grid">
        <div class="kv-item">
          <div class="kv-label">Date</div>
          <div class="kv-value">${escapeHtml(evaluation.effective_date)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-label">Status</div>
          <div class="kv-value">${escapeHtml(evaluation.effective_status)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-label">Course</div>
          <div class="kv-value">${escapeHtml(course)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-label">Mode</div>
          <div class="kv-value">${escapeHtml(mode)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-label">Soft Warning</div>
          <div class="kv-value">${escapeHtml(evaluation.soft_warning_time)}</div>
        </div>
        <div class="kv-item">
          <div class="kv-label">Deadline</div>
          <div class="kv-value">${escapeHtml(evaluation.deadline_time)}</div>
        </div>
      </div>
      <p class="muted" style="margin:10px 0 0;">
        Last sync: <span id="last-sync" class="mono">${escapeHtml(props.lastSyncedAt ?? "never")}</span>
      </p>
    </section>

    <section class="card">
      <div class="section-header">
        <h2 class="card-title" style="margin:0;">Allowlist Launcher</h2>
        <span class="badge badge-done">ALWAYS ACCESSIBLE</span>
      </div>
      <div class="allowlist-grid">
        <button id="btn-allow-dialer" type="button" class="allowlist-tile">
          <span>Emergency Calls</span>
          <span class="tile-sub">emergency_calls · Dialer</span>
        </button>
        <button id="btn-allow-sms" type="button" class="allowlist-tile">
          <span>Phone / SMS</span>
          <span class="tile-sub">phone_sms · Messages</span>
        </button>
        <button id="btn-allow-alarms" type="button" class="allowlist-tile">
          <span>Alarms</span>
          <span class="tile-sub">alarms · Clock</span>
        </button>
        <label for="input-photo-upload" class="allowlist-tile" style="cursor:pointer;">
          <span>Camera → PC</span>
          <span class="tile-sub">PNG/JPEG/WEBP ≤ 10 MB</span>
        </label>
      </div>
      <input id="input-photo-upload" class="file-input-hidden" type="file"
        accept="image/png,image/jpeg,image/webp" capture="environment" />
      <div id="upload-feedback" class="feedback">
        Capture or choose a photo to send directly to today's desktop session.
      </div>
    </section>

    <section class="card">
      <div class="section-header">
        <h2 class="card-title" style="margin:0;">Timelapse Recorder</h2>
        <span class="badge badge-accent">@eng.jomanoel</span>
      </div>
      <p class="muted" style="margin-top:0;">
        Record study reels cleanly with screen wake lock and orientation control.
        Save clips to <code class="mono">Movies/MonolithReels/</code>.
      </p>
      <div id="reel-timer" class="timer-display">${escapeHtml(formatDuration(activeElapsedSec))}</div>
      <div class="btn-row" style="margin-bottom:10px;">
        <button id="btn-open-video-camera" type="button" class="btn btn-primary">
          Open Camera Recorder
        </button>
        <button id="btn-toggle-reel-timer" type="button" class="btn ${props.activeReelStartMs !== null ? "btn-done" : ""}">
          ${props.activeReelStartMs !== null ? "Stop &amp; Log Timer" : "Start Session Timer"}
        </button>
      </div>

      <label class="toggle-row" for="toggle-keep-awake">
        <span>Keep Screen Awake</span>
        <input id="toggle-keep-awake" type="checkbox" ${props.keepScreenOn ? "checked" : ""} />
      </label>

      <div class="field" style="margin-bottom:8px;">
        <label for="select-orientation">Orientation Lock</label>
        <select id="select-orientation" class="select">
          <option value="portrait" ${props.orientation === "portrait" ? "selected" : ""}>Portrait (Reels 9:16)</option>
          <option value="landscape" ${props.orientation === "landscape" ? "selected" : ""}>Landscape (16:9)</option>
          <option value="unlocked" ${props.orientation === "unlocked" ? "selected" : ""}>Unlocked (Auto)</option>
        </select>
      </div>

      <h3 class="card-title" style="margin-top:12px;">Recent Recorded Sessions</h3>
      <ul class="session-log">${recentLogsHtml}</ul>
    </section>

    <section class="card">
      <h2 class="card-title">Emergency Bypass</h2>
      <p class="muted" style="margin-top:0;">
        Logs a local bypass for today only. Requires typing the exact confirmation phrase.
      </p>
      <button id="btn-open-bypass" type="button" class="btn btn-danger">
        Open Emergency Bypass
      </button>
    </section>

    <div id="bypass-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="bypass-modal-title">
      <div class="modal-panel">
        <h2 id="bypass-modal-title" class="status-headline" style="font-size:1.1rem;">Emergency Bypass Confirmation</h2>
        <p class="muted">Type the exact phrase below to log a local bypass for today (<span id="bypass-date">${escapeHtml(evaluation.effective_date)}</span>):</p>
        <div class="phrase-box">${escapeHtml(EMERGENCY_BYPASS_PHRASE)}</div>

        <div class="field">
          <label for="bypass-phrase-input">Confirmation Phrase (<span id="bypass-char-count">0</span> / ${EMERGENCY_BYPASS_PHRASE.length} chars, min 30)</label>
          <textarea id="bypass-phrase-input" class="textarea" spellcheck="false" autocomplete="off"
            placeholder="Type exact confirmation phrase"></textarea>
        </div>

        <div class="field">
          <label for="bypass-reason-input">Reason (Optional)</label>
          <input id="bypass-reason-input" class="input" type="text"
            placeholder="Optional context for local audit log" />
        </div>

        <div id="bypass-feedback" class="feedback">Exact phrase required to confirm bypass.</div>

        <div class="btn-row" style="margin-top:12px;">
          <button id="btn-cancel-bypass" type="button" class="btn">Cancel</button>
          <button id="btn-confirm-bypass" type="button" class="btn btn-danger" disabled>Confirm Bypass</button>
        </div>
      </div>
    </div>

    <footer class="footer-note">
      Local-only · No cloud · Samsung Galaxy A36
    </footer>
  `;

  container.querySelector("#btn-open-pairing")?.addEventListener("click", () => {
    props.onOpenPairing();
  });

  const syncBtn = container.querySelector<HTMLButtonElement>("#btn-sync-now");
  syncBtn?.addEventListener("click", async () => {
    syncBtn.disabled = true;
    await props.onSyncNow();
    syncBtn.disabled = false;
  });

  container.querySelector("#btn-allow-dialer")?.addEventListener("click", openDialer);
  container.querySelector("#btn-allow-sms")?.addEventListener("click", openSms);
  container.querySelector("#btn-allow-alarms")?.addEventListener("click", openAlarms);

  const photoInput = container.querySelector<HTMLInputElement>("#input-photo-upload");
  const uploadFeedback = container.querySelector<HTMLDivElement>("#upload-feedback");
  photoInput?.addEventListener("change", async () => {
    const file = photoInput.files?.[0];
    if (!file || !uploadFeedback) return;

    const validation = validateAttachmentCandidate(file.name, file.type, file.size);
    if (!validation.valid) {
      uploadFeedback.className = "feedback error";
      uploadFeedback.textContent = validation.error ?? "Invalid image selected.";
      photoInput.value = "";
      return;
    }

    if (!props.config) {
      uploadFeedback.className = "feedback warn";
      uploadFeedback.textContent = "Pair with the desktop app first to upload photos.";
      photoInput.value = "";
      return;
    }

    uploadFeedback.className = "feedback";
    uploadFeedback.textContent = `Uploading ${file.name} (${formatBytes(file.size)})...`;

    try {
      const uploadDay = getLocalDateString();
      photoInput.disabled = true;
      const base64 = await fileToBase64(file);
      const client = new MonolithLanClient(props.config);
      const result = await client.uploadAttachment({
        date: uploadDay,
        filename: file.name,
        mime_type: file.type,
        data_base64: base64,
        source_device: props.config.device_name,
      });
      uploadFeedback.className = "feedback ok";
      uploadFeedback.textContent = `Sent ${result.inbox_item.filename} (${formatBytes(result.inbox_item.size_bytes)}) to ${result.session_date} · Total attachments: ${result.total_attachments}`;
    } catch (err) {
      uploadFeedback.className = "feedback error";
      uploadFeedback.textContent =
        err instanceof Error ? err.message : "Upload failed.";
    } finally {
      photoInput.disabled = false;
      photoInput.value = "";
    }
  });

  container.querySelector("#btn-open-video-camera")?.addEventListener("click", () => {
    openVideoRecorder();
  });

  container.querySelector("#btn-toggle-reel-timer")?.addEventListener("click", () => {
    if (container.querySelector("#btn-toggle-reel-timer")?.classList.contains("btn-done")) {
      props.onStopReelSession();
    } else {
      props.onStartReelSession();
    }
  });

  const keepAwakeToggle = container.querySelector<HTMLInputElement>("#toggle-keep-awake");
  keepAwakeToggle?.addEventListener("change", () => {
    props.onToggleKeepScreenOn(keepAwakeToggle.checked);
  });

  const orientationSelect = container.querySelector<HTMLSelectElement>("#select-orientation");
  orientationSelect?.addEventListener("change", () => {
    const value = orientationSelect.value as OrientationLockMode;
    props.onOrientationChange(value);
  });

  const modal = container.querySelector<HTMLDivElement>("#bypass-modal");
  const openBypassBtn = container.querySelector<HTMLButtonElement>("#btn-open-bypass");
  const cancelBypassBtn = container.querySelector<HTMLButtonElement>("#btn-cancel-bypass");
  const confirmBypassBtn = container.querySelector<HTMLButtonElement>("#btn-confirm-bypass");
  const phraseInput = container.querySelector<HTMLTextAreaElement>("#bypass-phrase-input");
  const reasonInput = container.querySelector<HTMLInputElement>("#bypass-reason-input");
  const charCountEl = container.querySelector<HTMLSpanElement>("#bypass-char-count");
  const bypassFeedback = container.querySelector<HTMLDivElement>("#bypass-feedback");

  const updateBypassValidation = () => {
    if (!phraseInput || !charCountEl || !confirmBypassBtn || !bypassFeedback) return;
    const check = validateBypassPhrase(phraseInput.value);
    charCountEl.textContent = String(check.charCount);
    confirmBypassBtn.disabled = !check.valid;
    if (check.valid) {
      bypassFeedback.className = "feedback ok";
      bypassFeedback.textContent = "Phrase matches. Ready to record local bypass.";
    } else if (check.charCount === 0) {
      bypassFeedback.className = "feedback";
      bypassFeedback.textContent = "Exact phrase required to confirm bypass.";
    } else {
      bypassFeedback.className = "feedback warn";
      bypassFeedback.textContent = check.error ?? "Phrase does not match.";
    }
  };

  openBypassBtn?.addEventListener("click", () => {
    modal?.classList.remove("hidden");
    updateBypassValidation();
    phraseInput?.focus();
  });

  function closeBypass(): void {
    modal?.classList.add("hidden");
    if (phraseInput) phraseInput.value = "";
    if (reasonInput) reasonInput.value = "";
    updateBypassValidation();
  }
  cancelBypassBtn?.addEventListener("click", closeBypass);

  phraseInput?.addEventListener("input", updateBypassValidation);

  confirmBypassBtn?.addEventListener("click", () => {
    if (!phraseInput) return;
    const check = validateBypassPhrase(phraseInput.value);
    if (!check.valid) {
      updateBypassValidation();
      return;
    }
    if (container.querySelector("#bypass-date")?.textContent !== getLocalDateString()) {
      closeBypass();
      void props.onSyncNow();
      return;
    }
    const entry: LocalBypassAuditEntry = {
      date: getLocalDateString(),
      confirmation_phrase: phraseInput.value.trim(),
      reason: reasonInput?.value.trim() ?? "",
      created_at: new Date().toISOString(),
    };
    try {
      props.onRecordBypass(entry);
      closeBypass();
    } catch {
      if (bypassFeedback) bypassFeedback.textContent = "Could not save bypass. Please retry.";
    }
  });
}
