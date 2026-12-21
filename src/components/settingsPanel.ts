import type { ScheduleEntry, StubResponse } from "../types/contract";
import { getWeekdayName } from "../utils/date";
import { escapeHtml } from "../utils/html";

export interface SettingsPanelCallbacks {
  getTodayDate: () => string;
  onLoadSchedule: () => Promise<ScheduleEntry[]>;
  onSaveSchedule: (entries: ScheduleEntry[]) => Promise<ScheduleEntry[]>;
  onCheckFeynmanGate: (date: string) => Promise<StubResponse>;
  onCheckDeadlineBlocker: () => Promise<StubResponse>;
  onCheckLanSyncStatus: () => Promise<StubResponse>;
  onError: (message: string) => void;
}

export class SettingsPanelComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: SettingsPanelCallbacks;

  private entries: ScheduleEntry[] = [];
  private isLoading = false;
  private isSaving = false;
  private saveMessage = "";
  private stubResults: Record<string, StubResponse> = {};

  constructor(callbacks: SettingsPanelCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("section");
    this.el.className = "settings-view hidden";
    this.el.setAttribute("aria-label", "Settings and stub status");
    this.el.addEventListener("click", (event) => {
      void this.handleClick(event);
    });
  }

  getElement(): HTMLElement {
    return this.el;
  }

  setVisible(visible: boolean): void {
    this.el.classList.toggle("hidden", !visible);
  }

  async refresh(): Promise<void> {
    this.isLoading = true;
    this.saveMessage = "";
    this.render();
    try {
      const loaded = await this.callbacks.onLoadSchedule();
      this.entries = [...loaded].sort((a, b) => a.weekday - b.weekday);
    } finally {
      this.isLoading = false;
      this.render();
    }
  }

  private render(): void {
    const scheduleContent = this.isLoading
      ? `<div class="empty-state">Loading schedule…</div>`
      : `
        <table class="schedule-table">
          <thead>
            <tr>
              <th>Weekday</th>
              <th class="code-col">Course Code</th>
              <th>Course Label</th>
            </tr>
          </thead>
          <tbody>
            ${this.entries
              .map(
                (entry) => `
                <tr data-weekday="${entry.weekday}">
                  <td class="weekday-cell">${escapeHtml(getWeekdayName(entry.weekday))}</td>
                  <td>
                    <input
                      type="text"
                      class="text-input"
                      data-field="course_code"
                      data-weekday="${entry.weekday}"
                      value="${escapeHtml(entry.course_code)}"
                      ${this.isSaving ? "disabled" : ""}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      class="text-input"
                      data-field="course_label"
                      data-weekday="${entry.weekday}"
                      value="${escapeHtml(entry.course_label)}"
                      ${this.isSaving ? "disabled" : ""}
                    />
                  </td>
                </tr>
              `,
              )
              .join("")}
          </tbody>
        </table>
        <div class="settings-actions">
          <button type="button" class="btn btn-primary" data-action="save-schedule" ${this.isSaving ? "disabled" : ""}>
            ${this.isSaving ? "Saving…" : "Save Schedule"}
          </button>
          ${
            this.saveMessage
              ? `<span class="save-status saved">${escapeHtml(this.saveMessage)}</span>`
              : ""
          }
        </div>
      `;

    const renderStubOutput = (key: string): string => {
      const res = this.stubResults[key];
      if (!res) return "";
      return `<pre class="stub-output">phase: ${res.phase}
feature: ${escapeHtml(res.feature)}
status: ${escapeHtml(res.status)}
message: ${escapeHtml(res.message)}</pre>`;
    };

    this.el.innerHTML = `
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Weekly Schedule (Mon–Sun)</h2>
          <span class="mono">Saves immediately to Today view</span>
        </div>
        ${scheduleContent}
      </div>
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Phase 2 / Phase 3 Stub Checks</h2>
          <span class="mono">Read-only status</span>
        </div>
        <div class="stub-grid">
          <div class="stub-card">
            <div class="stub-title">Phase 2 · Feynman Gate</div>
            <button type="button" class="btn btn-sm" data-action="stub-feynman">Check Status</button>
            ${renderStubOutput("feynman")}
          </div>
          <div class="stub-card">
            <div class="stub-title">Phase 3 · 20:00 Deadline Blocker</div>
            <button type="button" class="btn btn-sm" data-action="stub-blocker">Check Status</button>
            ${renderStubOutput("blocker")}
          </div>
          <div class="stub-card">
            <div class="stub-title">Phase 3 · LAN Sync</div>
            <button type="button" class="btn btn-sm" data-action="stub-lan">Check Status</button>
            ${renderStubOutput("lan")}
          </div>
        </div>
      </div>
    `;
  }

  private collectEntries(): ScheduleEntry[] | null {
    const next: ScheduleEntry[] = [];
    for (const original of this.entries) {
      const codeInput = this.el.querySelector<HTMLInputElement>(
        `input[data-field="course_code"][data-weekday="${original.weekday}"]`,
      );
      const labelInput = this.el.querySelector<HTMLInputElement>(
        `input[data-field="course_label"][data-weekday="${original.weekday}"]`,
      );
      const course_code = (codeInput?.value ?? "").trim();
      const course_label = (labelInput?.value ?? "").trim();
      if (!course_code || !course_label) {
        this.callbacks.onError(
          `Weekday ${getWeekdayName(original.weekday)} requires both a course code and label.`,
        );
        return null;
      }
      next.push({
        weekday: original.weekday,
        course_code,
        course_label,
      });
    }
    return next;
  }

  private async handleClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const btn = target.closest<HTMLButtonElement>("button[data-action]");
    if (!btn || btn.disabled) return;

    const action = btn.dataset.action;
    if (action === "save-schedule") {
      const collected = this.collectEntries();
      if (!collected) return;
      this.isSaving = true;
      this.saveMessage = "";
      this.render();
      try {
        const saved = await this.callbacks.onSaveSchedule(collected);
        this.entries = [...saved].sort((a, b) => a.weekday - b.weekday);
        this.saveMessage = "Schedule saved and Today view refreshed.";
      } catch {
        /* Error already surfaced via host banner */
      } finally {
        this.isSaving = false;
        this.render();
      }
      return;
    }

    try {
      if (action === "stub-feynman") {
        this.stubResults.feynman = await this.callbacks.onCheckFeynmanGate(this.callbacks.getTodayDate());
        this.render();
        return;
      }

      if (action === "stub-blocker") {
        this.stubResults.blocker = await this.callbacks.onCheckDeadlineBlocker();
        this.render();
        return;
      }

      if (action === "stub-lan") {
        this.stubResults.lan = await this.callbacks.onCheckLanSyncStatus();
        this.render();
      }
    } catch {
      /* Error already surfaced via host banner */
    }
  }
}
