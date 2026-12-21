import {
  EMERGENCY_BYPASS_PHRASE,
  type BlockerBypassPayload,
  type BlockerBypassResult,
  type BlockerStatus,
} from "../types/contract";
import { formatIpcError } from "../api/ipc";
import { formatTimestamp } from "../utils/date";
import { escapeHtml } from "../utils/html";

export interface BlockerBannerCallbacks {
  onBypass: (payload: BlockerBypassPayload) => Promise<BlockerBypassResult>;
}

const NOTIFY_STORAGE_KEY = "ufpi_blocker_soft_warning_notified_date";

function alreadyNotifiedForDate(date: string, memoryDate: string): boolean {
  if (memoryDate === date) return true;
  try {
    return window.localStorage.getItem(NOTIFY_STORAGE_KEY) === date;
  } catch {
    return false;
  }
}

function markNotifiedForDate(date: string): void {
  try {
    window.localStorage.setItem(NOTIFY_STORAGE_KEY, date);
  } catch {
    /* Ignore storage access errors in restricted webviews */
  }
}

export class BlockerBannerComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: BlockerBannerCallbacks;

  private status: BlockerStatus | null = null;
  private notifiedDate = "";
  private modalBackdrop: HTMLElement | null = null;
  private isSubmittingBypass = false;

  constructor(callbacks: BlockerBannerCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("section");
    this.el.className = "blocker-banner-host hidden";
    this.el.setAttribute("aria-label", "Windows 10 Pro blocker status");
    this.el.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest("button[data-action='open-bypass-modal']")) {
        this.openBypassModal();
      }
    });
  }

  getElement(): HTMLElement {
    return this.el;
  }

  sync(status: BlockerStatus | null): void {
    this.status = status;
    if (status && status.phase === "SOFT_WARNING") {
      this.maybeSendSoftWarningNotification(status);
    }
    this.render();
  }

  dispose(): void {
    this.closeBypassModal();
  }

  private maybeSendSoftWarningNotification(status: BlockerStatus): void {
    if (!status.date || alreadyNotifiedForDate(status.date, this.notifiedDate)) {
      return;
    }
    this.notifiedDate = status.date;
    markNotifiedForDate(status.date);

    if (typeof window === "undefined" || !("Notification" in window)) {
      return;
    }
    try {
      const title = "UFPI Study Tracker — Soft Warning";
      const body = `Session for ${status.date} is still PENDING. Hard cutoff is scheduled for ${status.deadline_time}.`;
      if (Notification.permission === "granted") {
        new Notification(title, { body });
      } else if (Notification.permission === "default") {
        void Notification.requestPermission().then((perm) => {
          if (perm === "granted") {
            new Notification(title, { body });
          }
        });
      }
    } catch {
      /* Notification API is best-effort only */
    }
  }

  private render(): void {
    const status = this.status;
    if (!status || status.phase === "IDLE" || status.phase === "OFF_DAY") {
      this.el.classList.add("hidden");
      this.el.innerHTML = "";
      return;
    }

    this.el.classList.remove("hidden");

    if (status.phase === "SOFT_WARNING") {
      this.el.innerHTML = `
        <div class="blocker-banner blocker-soft" role="status">
          <div class="blocker-banner-main">
            <div class="blocker-banner-header">
              <span class="blocker-phase-pill blocker-pill-warn">SOFT WARNING</span>
              <span class="blocker-banner-title">Today's session is still PENDING</span>
            </div>
            <p class="blocker-banner-copy">
              Soft warning window started at <span class="mono">${escapeHtml(status.soft_warning_time)}</span>.
              Windows 10 Pro blocker cutoff is scheduled for <span class="mono">${escapeHtml(status.deadline_time)}</span>
              (${status.dry_run ? "dry-run mode" : "active mode"}).
            </p>
          </div>
          <div class="blocker-banner-meta mono">
            <span>lock: OFF</span>
          </div>
        </div>
      `;
      return;
    }

    if (status.phase === "HARD_CUTOFF") {
      const modeTag = status.dry_run ? "DRY RUN" : "ACTIVE";
      const modePillClass = status.dry_run ? "blocker-pill-warn" : "blocker-pill-error";
      const matched = status.dry_run
        ? status.would_block_processes
        : status.blocked_actions_taken;
      const listLabel = status.dry_run ? "Would block" : "Blocked actions";
      const processChips =
        matched.length > 0
          ? matched
              .map((proc) => `<span class="blocker-process-chip">${escapeHtml(proc)}</span>`)
              .join("")
          : `<span class="blocker-meta-muted">No matching distraction processes detected at last check.</span>`;

      const hostsNote = status.hosts_elevation_required
        ? `<div class="blocker-inline-note">Hosts file edit requires Windows 10 Pro elevation — process check remains active without crash.</div>`
        : status.hosts_block_active
          ? `<div class="blocker-inline-note">Hosts marker block is active for configured domains.</div>`
          : "";

      this.el.innerHTML = `
        <div class="blocker-banner blocker-hard" role="alert">
          <div class="blocker-banner-main">
            <div class="blocker-banner-header">
              <span class="blocker-phase-pill blocker-pill-error">HARD CUTOFF</span>
              <span class="blocker-phase-pill ${modePillClass}">${modeTag}</span>
              <span class="blocker-banner-title">
                ${escapeHtml(status.deadline_time)} cutoff reached · lock active
              </span>
            </div>
            <div class="blocker-process-row">
              <span class="blocker-process-label">${listLabel}:</span>
              <div class="blocker-chips">${processChips}</div>
            </div>
            ${hostsNote}
          </div>
          <div class="blocker-banner-actions">
            <button type="button" class="btn btn-danger btn-sm" data-action="open-bypass-modal">
              Emergency Bypass
            </button>
          </div>
        </div>
      `;
      return;
    }

    if (status.phase === "UNLOCKED_DONE") {
      this.el.innerHTML = `
        <div class="blocker-banner blocker-unlocked" role="status">
          <div class="blocker-banner-main">
            <div class="blocker-banner-header">
              <span class="blocker-phase-pill blocker-pill-pass">UNLOCKED_DONE</span>
              <span class="blocker-banner-title">Session completed — distraction lock cleared</span>
            </div>
          </div>
          <div class="blocker-banner-meta mono">
            <span>lock: OFF · ${escapeHtml(formatTimestamp(status.evaluated_at))}</span>
          </div>
        </div>
      `;
      return;
    }

    // BYPASSED
    this.el.innerHTML = `
      <div class="blocker-banner blocker-bypassed" role="status">
        <div class="blocker-banner-main">
          <div class="blocker-banner-header">
            <span class="blocker-phase-pill blocker-pill-warn">BYPASSED</span>
            <span class="blocker-banner-title">Emergency bypass logged for ${escapeHtml(status.date)} — lock cleared</span>
          </div>
        </div>
        <div class="blocker-banner-meta mono">
          <span>bypass_used: true · lock: OFF</span>
        </div>
      </div>
    `;
  }

  private openBypassModal(): void {
    this.closeBypassModal();

    const backdrop = document.createElement("div");
    backdrop.className = "bypass-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-labelledby", "bypass-modal-title");

    const requiredLen = EMERGENCY_BYPASS_PHRASE.length;

    backdrop.innerHTML = `
      <div class="bypass-dialog">
        <div class="bypass-header">
          <h2 id="bypass-modal-title" class="bypass-title">Emergency Blocker Bypass</h2>
          <button type="button" class="btn btn-sm" data-action="close-bypass">Cancel</button>
        </div>
        <p class="bypass-description">
          This logs a timestamped bypass entry in SQLite and clears today's lock.
          Type the exact confirmation phrase below to proceed.
        </p>
        <div class="bypass-phrase-box">
          <span class="bypass-phrase-label">Required phrase (${requiredLen} characters):</span>
          <code class="bypass-phrase-text" data-role="required-phrase">${escapeHtml(EMERGENCY_BYPASS_PHRASE)}</code>
        </div>
        <div class="provider-field">
          <div class="bypass-label-row">
            <label class="field-label" for="bypass-confirmation-input">Confirmation Phrase</label>
            <span class="bypass-counter mono" data-role="char-counter">0 / ${requiredLen} · exact match required</span>
          </div>
          <input
            id="bypass-confirmation-input"
            type="text"
            class="text-input"
            data-role="phrase-input"
            autocomplete="off"
            spellcheck="false"
            placeholder="Type the exact confirmation phrase"
          />
        </div>
        <div class="provider-field">
          <label class="field-label" for="bypass-reason-input">Reason (optional)</label>
          <textarea
            id="bypass-reason-input"
            class="bypass-textarea"
            data-role="reason-input"
            rows="3"
            placeholder="Optional context for your audit log (e.g., urgent lab software, emergency)"
          ></textarea>
        </div>
        <div class="field-error hidden" data-role="bypass-error" role="alert"></div>
        <div class="bypass-actions">
          <button type="button" class="btn" data-action="close-bypass">Keep Lock Active</button>
          <button type="button" class="btn btn-danger" data-action="submit-bypass" disabled>
            Confirm Emergency Bypass
          </button>
        </div>
      </div>
    `;

    const phraseInput = backdrop.querySelector<HTMLInputElement>("input[data-role='phrase-input']");
    const reasonInput = backdrop.querySelector<HTMLTextAreaElement>(
      "textarea[data-role='reason-input']",
    );
    const counterEl = backdrop.querySelector<HTMLElement>("[data-role='char-counter']");
    const errorEl = backdrop.querySelector<HTMLElement>("[data-role='bypass-error']");
    const submitBtn = backdrop.querySelector<HTMLButtonElement>(
      "button[data-action='submit-bypass']",
    );

    const updateValidation = (): void => {
      const value = (phraseInput?.value ?? "").trim();
      const matched = value === EMERGENCY_BYPASS_PHRASE;
      if (counterEl) {
        counterEl.textContent = matched
          ? `${value.length} / ${requiredLen} · exact match`
          : `${value.length} / ${requiredLen} · exact match required`;
        counterEl.classList.toggle("matched", matched);
      }
      if (phraseInput) {
        phraseInput.classList.toggle("invalid", value.length > 0 && !matched);
      }
      if (submitBtn) {
        submitBtn.disabled = !matched || this.isSubmittingBypass;
      }
    };

    const submitBypass = async (): Promise<void> => {
      const phrase = (phraseInput?.value ?? "").trim();
      const reason = (reasonInput?.value ?? "").trim();
      if (phrase !== EMERGENCY_BYPASS_PHRASE || this.isSubmittingBypass) {
        updateValidation();
        return;
      }
      this.isSubmittingBypass = true;
      if (errorEl) {
        errorEl.textContent = "";
        errorEl.classList.add("hidden");
      }
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "Recording Bypass…";
      }
      try {
        const result = await this.callbacks.onBypass({
          confirmation_phrase: phrase,
          reason,
        });
        this.status = result.blocker_status;
        this.render();
        this.closeBypassModal();
      } catch (err: unknown) {
        if (errorEl) {
          errorEl.textContent = formatIpcError(err);
          errorEl.classList.remove("hidden");
        }
        if (submitBtn) {
          submitBtn.textContent = "Confirm Emergency Bypass";
        }
      } finally {
        this.isSubmittingBypass = false;
        updateValidation();
      }
    };

    phraseInput?.addEventListener("input", () => updateValidation());
    phraseInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void submitBypass();
      }
    });

    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) {
        this.closeBypassModal();
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest("button[data-action='close-bypass']")) {
        this.closeBypassModal();
      } else if (target.closest("button[data-action='submit-bypass']")) {
        void submitBypass();
      }
    });

    window.addEventListener("keydown", this.handleModalKeyDown);
    document.body.appendChild(backdrop);
    this.modalBackdrop = backdrop;
    phraseInput?.focus();
  }

  private readonly handleModalKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      this.closeBypassModal();
    }
  };

  private closeBypassModal(): void {
    window.removeEventListener("keydown", this.handleModalKeyDown);
    if (this.modalBackdrop) {
      this.modalBackdrop.remove();
      this.modalBackdrop = null;
    }
  }
}
