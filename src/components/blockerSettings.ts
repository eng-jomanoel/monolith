import type {
  BlockerBypassAuditEntry,
  BlockerConfig,
  BlockerConfigInput,
  BlockerStatus,
} from "../types/contract";
import { formatTimestamp } from "../utils/date";
import { escapeHtml } from "../utils/html";

export interface BlockerSettingsCallbacks {
  onLoadStatus: () => Promise<BlockerStatus>;
  onLoadAuditLog: () => Promise<BlockerBypassAuditEntry[]>;
  onSaveConfig: (config: BlockerConfigInput) => Promise<BlockerConfig>;
  onArmNow: (dryRun?: boolean) => Promise<BlockerStatus>;
  onError: (message: string) => void;
}

const HHMM_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function phasePillClass(phase: BlockerStatus["phase"]): string {
  if (phase === "HARD_CUTOFF") return "blocker-pill-error";
  if (phase === "SOFT_WARNING" || phase === "BYPASSED") return "blocker-pill-warn";
  if (phase === "UNLOCKED_DONE") return "blocker-pill-pass";
  return "blocker-pill-muted";
}

export class BlockerSettingsComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: BlockerSettingsCallbacks;

  private status: BlockerStatus | null = null;
  private auditLog: BlockerBypassAuditEntry[] = [];
  private isLoading = false;
  private isSaving = false;
  private isArming = false;
  private saveMessage = "";
  private formDirty = false;

  constructor(callbacks: BlockerSettingsCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("div");
    this.el.className = "panel";
    this.el.setAttribute("aria-label", "Windows 10 Pro distraction blocker settings");
    this.el.addEventListener("input", () => {
      this.formDirty = true;
    });
    this.el.addEventListener("change", () => {
      this.formDirty = true;
    });
    this.el.addEventListener("click", (event) => {
      void this.handleClick(event);
    });
    this.render();
  }

  getElement(): HTMLElement {
    return this.el;
  }

  async refresh(): Promise<void> {
    this.isLoading = true;
    this.saveMessage = "";
    if (!this.status) {
      this.render();
    }
    try {
      const [status, audit] = await Promise.all([
        this.callbacks.onLoadStatus(),
        this.callbacks.onLoadAuditLog(),
      ]);
      this.status = status;
      this.auditLog = audit;
      this.formDirty = false;
    } finally {
      this.isLoading = false;
      this.render();
    }
  }

  syncStatus(status: BlockerStatus): void {
    this.status = status;
    // Update only the live status & elevation slots so active form edits stay untouched.
    const statusSlot = this.el.querySelector<HTMLElement>("[data-role='blocker-status-summary']");
    const elevationSlot = this.el.querySelector<HTMLElement>("[data-role='blocker-elevation-note']");
    if (statusSlot && elevationSlot) {
      statusSlot.innerHTML = this.renderStatusSummary(status);
      elevationSlot.innerHTML = this.renderElevationNote(status);
      return;
    }
    if (!this.formDirty) {
      this.render();
    }
  }

  setAuditLog(entries: BlockerBypassAuditEntry[]): void {
    this.auditLog = entries;
    const auditSlot = this.el.querySelector<HTMLElement>("[data-role='blocker-audit-section']");
    if (auditSlot) {
      auditSlot.innerHTML = this.renderAuditTable();
      return;
    }
    this.render();
  }

  private renderStatusSummary(status: BlockerStatus | null): string {
    if (!status) {
      return `<div class="empty-state">Blocker status not loaded yet.</div>`;
    }

    const matched = status.dry_run ? status.would_block_processes : status.blocked_actions_taken;
    const matchedLabel = status.dry_run ? "Would block" : "Actions taken";
    const matchedText = matched.length > 0 ? matched.join(", ") : "None";

    return `
      <div class="blocker-status-grid">
        <div class="blocker-stat">
          <span class="blocker-stat-label">armed</span>
          <span class="blocker-stat-value mono">${status.armed ? "true" : "false"}</span>
        </div>
        <div class="blocker-stat">
          <span class="blocker-stat-label">phase</span>
          <span class="blocker-phase-pill ${phasePillClass(status.phase)}">${escapeHtml(status.phase)}</span>
        </div>
        <div class="blocker-stat">
          <span class="blocker-stat-label">lock_active</span>
          <span class="blocker-stat-value mono">${status.lock_active ? "true" : "false"}</span>
        </div>
        <div class="blocker-stat">
          <span class="blocker-stat-label">deadline_triggered</span>
          <span class="blocker-stat-value mono">${status.deadline_triggered ? "true" : "false"}</span>
        </div>
        <div class="blocker-stat">
          <span class="blocker-stat-label">bypass_used</span>
          <span class="blocker-stat-value mono">${status.bypass_used ? "true" : "false"}</span>
        </div>
        <div class="blocker-stat">
          <span class="blocker-stat-label">dry_run</span>
          <span class="blocker-stat-value mono">${status.dry_run ? "true" : "false"}</span>
        </div>
      </div>
      <div class="blocker-status-meta mono">
        <span>${matchedLabel}: ${escapeHtml(matchedText)}</span>
        <span>hosts_block_active: ${status.hosts_block_active ? "true" : "false"}</span>
        <span>evaluated: ${escapeHtml(status.evaluated_at ? formatTimestamp(status.evaluated_at) : "—")}</span>
      </div>
    `;
  }

  private renderElevationNote(status: BlockerStatus | null): string {
    if (!status?.hosts_elevation_required) {
      return "";
    }
    return `
      <div class="elevation-warning" role="alert">
        Administrator elevation is required on Windows 10 Pro to update the guarded hosts marker block.
        Process checks continue without error.
      </div>
    `;
  }

  private renderAuditTable(): string {
    if (this.auditLog.length === 0) {
      return `<div class="empty-state">No emergency bypass entries recorded.</div>`;
    }

    return `
      <div class="audit-table-wrap">
        <table class="audit-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Reason</th>
              <th>Created At</th>
            </tr>
          </thead>
          <tbody>
            ${this.auditLog
              .map(
                (entry) => `
                  <tr>
                    <td class="mono">${escapeHtml(entry.date)}</td>
                    <td>${entry.reason.trim() ? escapeHtml(entry.reason) : `<span class="blocker-meta-muted">—</span>`}</td>
                    <td class="mono">${escapeHtml(formatTimestamp(entry.created_at))}</td>
                  </tr>
                `,
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  private render(): void {
    const cfg: BlockerConfig = this.status?.config ?? {
      enabled: true,
      dry_run: true,
      soft_warning_time: "19:00",
      deadline_time: "20:00",
      blocked_processes: [],
      allowed_processes: [],
      hosts_block_enabled: false,
      blocked_domains: [],
    };
    const busy = this.isSaving || this.isArming;
    const disabledAttr = busy ? "disabled" : "";

    this.el.innerHTML = `
      <div class="panel-header">
        <h2 class="panel-title">Windows 10 Pro · Deadline Blocker</h2>
        <span class="mono">Standard Win32 process check + optional guarded hosts marker</span>
      </div>
      ${
        this.isLoading && !this.status
          ? `<div class="empty-state">Loading blocker configuration…</div>`
          : `
            <div class="blocker-form">
              <div data-role="blocker-status-summary">
                ${this.renderStatusSummary(this.status)}
              </div>

              <div class="blocker-toggle-row">
                <label class="provider-checkbox-row" for="blocker-enabled">
                  <input
                    id="blocker-enabled"
                    type="checkbox"
                    data-blocker="enabled"
                    ${cfg.enabled ? "checked" : ""}
                    ${disabledAttr}
                  />
                  <span>Enable deadline blocker</span>
                </label>
                <label class="provider-checkbox-row" for="blocker-dry-run">
                  <input
                    id="blocker-dry-run"
                    type="checkbox"
                    data-blocker="dry_run"
                    ${cfg.dry_run ? "checked" : ""}
                    ${disabledAttr}
                  />
                  <span>Dry-run (never kills processes or edits hosts)</span>
                </label>
              </div>

              <div class="blocker-grid">
                <div class="provider-field">
                  <label class="field-label" for="blocker-soft-warning">Soft Warning Time (HH:MM)</label>
                  <input
                    id="blocker-soft-warning"
                    type="text"
                    class="text-input"
                    data-blocker="soft_warning_time"
                    value="${escapeHtml(cfg.soft_warning_time)}"
                    placeholder="19:00"
                    autocomplete="off"
                    ${disabledAttr}
                  />
                </div>
                <div class="provider-field">
                  <label class="field-label" for="blocker-deadline-time">Deadline Time (HH:MM)</label>
                  <input
                    id="blocker-deadline-time"
                    type="text"
                    class="text-input"
                    data-blocker="deadline_time"
                    value="${escapeHtml(cfg.deadline_time)}"
                    placeholder="20:00"
                    autocomplete="off"
                    ${disabledAttr}
                  />
                </div>
                <div class="provider-field">
                  <label class="field-label" for="blocker-allowed-processes">Allowed Processes (one per line)</label>
                  <textarea
                    id="blocker-allowed-processes"
                    class="blocker-textarea"
                    data-blocker="allowed_processes"
                    rows="6"
                    spellcheck="false"
                    ${disabledAttr}
                  >${escapeHtml(cfg.allowed_processes.join("\n"))}</textarea>
                </div>
                <div class="provider-field">
                  <label class="field-label" for="blocker-blocked-processes">Blocked Processes (one per line)</label>
                  <textarea
                    id="blocker-blocked-processes"
                    class="blocker-textarea"
                    data-blocker="blocked_processes"
                    rows="6"
                    spellcheck="false"
                    ${disabledAttr}
                  >${escapeHtml(cfg.blocked_processes.join("\n"))}</textarea>
                </div>
              </div>

              <div class="blocker-hosts-section">
                <label class="provider-checkbox-row" for="blocker-hosts-enabled">
                  <input
                    id="blocker-hosts-enabled"
                    type="checkbox"
                    data-blocker="hosts_block_enabled"
                    ${cfg.hosts_block_enabled ? "checked" : ""}
                    ${disabledAttr}
                  />
                  <span>Enable optional hosts marker block (reversible, Windows 10 Pro)</span>
                </label>
                <div data-role="blocker-elevation-note">
                  ${this.renderElevationNote(this.status)}
                </div>
                <div class="provider-field">
                  <label class="field-label" for="blocker-blocked-domains">Blocked Domains (one per line)</label>
                  <textarea
                    id="blocker-blocked-domains"
                    class="blocker-textarea"
                    data-blocker="blocked_domains"
                    rows="4"
                    spellcheck="false"
                    ${disabledAttr}
                  >${escapeHtml(cfg.blocked_domains.join("\n"))}</textarea>
                </div>
              </div>

              <div class="settings-actions">
                <button
                  type="button"
                  class="btn btn-primary"
                  data-action="save-blocker-config"
                  ${disabledAttr}
                >${this.isSaving ? "Saving…" : "Save Blocker Config"}</button>
                <button
                  type="button"
                  class="btn"
                  data-action="arm-blocker-now"
                  ${disabledAttr}
                >${this.isArming ? "Evaluating…" : "Arm / Evaluate Now"}</button>
                ${
                  this.saveMessage
                    ? `<span class="save-status saved">${escapeHtml(this.saveMessage)}</span>`
                    : ""
                }
              </div>

              <div class="blocker-audit-wrapper">
                <div class="panel-header blocker-sub-header">
                  <h3 class="panel-title">Bypass Audit Log (Read-only)</h3>
                  <span class="mono">${this.auditLog.length} entr${this.auditLog.length === 1 ? "y" : "ies"}</span>
                </div>
                <div data-role="blocker-audit-section">
                  ${this.renderAuditTable()}
                </div>
              </div>
            </div>
          `
      }
    `;
  }

  private collectConfig(): BlockerConfigInput | null {
    const enabledEl = this.el.querySelector<HTMLInputElement>("input[data-blocker='enabled']");
    const dryRunEl = this.el.querySelector<HTMLInputElement>("input[data-blocker='dry_run']");
    const softEl = this.el.querySelector<HTMLInputElement>(
      "input[data-blocker='soft_warning_time']",
    );
    const deadlineEl = this.el.querySelector<HTMLInputElement>(
      "input[data-blocker='deadline_time']",
    );
    const allowedEl = this.el.querySelector<HTMLTextAreaElement>(
      "textarea[data-blocker='allowed_processes']",
    );
    const blockedEl = this.el.querySelector<HTMLTextAreaElement>(
      "textarea[data-blocker='blocked_processes']",
    );
    const hostsEl = this.el.querySelector<HTMLInputElement>(
      "input[data-blocker='hosts_block_enabled']",
    );
    const domainsEl = this.el.querySelector<HTMLTextAreaElement>(
      "textarea[data-blocker='blocked_domains']",
    );

    const soft_warning_time = (softEl?.value ?? "").trim();
    const deadline_time = (deadlineEl?.value ?? "").trim();

    if (!HHMM_PATTERN.test(soft_warning_time)) {
      this.callbacks.onError("Soft warning time must use 24-hour HH:MM format (e.g., 19:00).");
      return null;
    }
    if (!HHMM_PATTERN.test(deadline_time)) {
      this.callbacks.onError("Deadline time must use 24-hour HH:MM format (e.g., 20:00).");
      return null;
    }

    return {
      enabled: Boolean(enabledEl?.checked),
      dry_run: Boolean(dryRunEl?.checked),
      soft_warning_time,
      deadline_time,
      allowed_processes: parseLines(allowedEl?.value ?? ""),
      blocked_processes: parseLines(blockedEl?.value ?? ""),
      hosts_block_enabled: Boolean(hostsEl?.checked),
      blocked_domains: parseLines(domainsEl?.value ?? ""),
    };
  }

  private async handleClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const btn = target.closest<HTMLButtonElement>("button[data-action]");
    if (!btn || btn.disabled) return;

    const action = btn.dataset.action;
    if (action === "save-blocker-config") {
      const config = this.collectConfig();
      if (!config) return;
      this.isSaving = true;
      this.saveMessage = "";
      this.render();
      try {
        const saved = await this.callbacks.onSaveConfig(config);
        if (this.status) {
          this.status = {
            ...this.status,
            config: saved,
            dry_run: saved.dry_run,
            soft_warning_time: saved.soft_warning_time,
            deadline_time: saved.deadline_time,
          };
        }
        const refreshed = await this.callbacks.onLoadStatus();
        this.status = refreshed;
        this.formDirty = false;
        this.saveMessage = "Blocker configuration saved.";
      } catch {
        /* Error already surfaced via host banner */
      } finally {
        this.isSaving = false;
        this.render();
      }
      return;
    }

    if (action === "arm-blocker-now") {
      const dryRunEl = this.el.querySelector<HTMLInputElement>("input[data-blocker='dry_run']");
      const dryRun = dryRunEl ? dryRunEl.checked : undefined;
      this.isArming = true;
      this.saveMessage = "";
      this.render();
      try {
        const updated = await this.callbacks.onArmNow(dryRun);
        this.status = updated;
        this.saveMessage = `Blocker evaluated (${updated.phase}).`;
      } catch {
        /* Error already surfaced via host banner */
      } finally {
        this.isArming = false;
        this.render();
      }
    }
  }
}
