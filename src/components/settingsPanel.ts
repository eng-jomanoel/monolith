import type {
  AiProviderConfigInput,
  AiProviderConfigView,
  AiProviderKind,
  ScheduleEntry,
  StubResponse,
} from "../types/contract";
import { getWeekdayName } from "../utils/date";
import { escapeHtml } from "../utils/html";

export interface SettingsPanelCallbacks {
  onLoadSchedule: () => Promise<ScheduleEntry[]>;
  onSaveSchedule: (entries: ScheduleEntry[]) => Promise<ScheduleEntry[]>;
  onLoadAiProviderConfig: () => Promise<AiProviderConfigView>;
  onSaveAiProviderConfig: (config: AiProviderConfigInput) => Promise<AiProviderConfigView>;
  onCheckDeadlineBlocker: () => Promise<StubResponse>;
  onCheckLanSyncStatus: () => Promise<StubResponse>;
  onError: (message: string) => void;
}

const PROVIDER_OPTIONS: readonly { value: AiProviderKind; label: string }[] = [
  { value: "ollama", label: "Ollama (local)" },
  { value: "openai_compatible", label: "OpenAI-compatible API" },
  { value: "deterministic_local", label: "Deterministic local (offline)" },
];

export class SettingsPanelComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: SettingsPanelCallbacks;

  private entries: ScheduleEntry[] = [];
  private providerConfig: AiProviderConfigView | null = null;
  private isLoading = false;
  private isSavingSchedule = false;
  private isSavingProvider = false;
  private scheduleSaveMessage = "";
  private providerSaveMessage = "";
  private stubResults: Record<string, StubResponse> = {};

  constructor(callbacks: SettingsPanelCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("section");
    this.el.className = "settings-view hidden";
    this.el.setAttribute("aria-label", "Settings and provider configuration");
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
    this.scheduleSaveMessage = "";
    this.providerSaveMessage = "";
    this.render();
    try {
      const [loadedSchedule, loadedConfig] = await Promise.all([
        this.callbacks.onLoadSchedule(),
        this.callbacks.onLoadAiProviderConfig(),
      ]);
      this.entries = [...loadedSchedule].sort((a, b) => a.weekday - b.weekday);
      this.providerConfig = loadedConfig;
    } finally {
      this.isLoading = false;
      this.render();
    }
  }

  private renderStubMarkup(key: string): string {
    const res = this.stubResults[key];
    if (!res) return "";
    return `<pre class="stub-output">phase: ${res.phase}
feature: ${escapeHtml(res.feature)}
status: ${escapeHtml(res.status)}
message: ${escapeHtml(res.message)}</pre>`;
  }

  private renderProviderSection(): string {
    if (this.isLoading && !this.providerConfig) {
      return `<div class="empty-state">Loading AI provider configuration…</div>`;
    }

    const cfg: AiProviderConfigView = this.providerConfig ?? {
      provider_kind: "ollama",
      endpoint_url: "http://127.0.0.1:11434",
      model: "qwen2.5:7b-instruct",
      timeout_ms: 25000,
      has_api_key: false,
      api_key_preview: "",
      enabled: true,
    };

    const disabledAttr = this.isSavingProvider ? "disabled" : "";
    const optionsHtml = PROVIDER_OPTIONS.map(
      (opt) =>
        `<option value="${escapeHtml(opt.value)}" ${cfg.provider_kind === opt.value ? "selected" : ""}>${escapeHtml(opt.label)}</option>`,
    ).join("");

    const keyStatusText = cfg.has_api_key
      ? `Saved key: ${cfg.api_key_preview || "configured"}`
      : "No API key saved";

    return `
      <div class="provider-form">
        <div class="provider-grid">
          <div class="provider-field">
            <label class="field-label" for="ai-provider-kind">Provider Kind</label>
            <select
              id="ai-provider-kind"
              class="select-input"
              data-provider="provider_kind"
              ${disabledAttr}
            >${optionsHtml}</select>
          </div>
          <div class="provider-field">
            <label class="field-label" for="ai-provider-model">Model</label>
            <input
              id="ai-provider-model"
              type="text"
              class="text-input"
              data-provider="model"
              value="${escapeHtml(cfg.model)}"
              autocomplete="off"
              ${disabledAttr}
            />
          </div>
          <div class="provider-field provider-field-full">
            <label class="field-label" for="ai-provider-endpoint">Endpoint URL</label>
            <input
              id="ai-provider-endpoint"
              type="text"
              class="text-input"
              data-provider="endpoint_url"
              value="${escapeHtml(cfg.endpoint_url)}"
              placeholder="http://127.0.0.1:11434"
              autocomplete="off"
              ${disabledAttr}
            />
          </div>
          <div class="provider-field">
            <label class="field-label" for="ai-provider-timeout">Timeout (ms)</label>
            <input
              id="ai-provider-timeout"
              type="number"
              min="1000"
              max="120000"
              step="500"
              class="text-input"
              data-provider="timeout_ms"
              value="${cfg.timeout_ms}"
              ${disabledAttr}
            />
          </div>
          <div class="provider-field">
            <div class="provider-key-row">
              <label class="field-label" for="ai-provider-apikey">API Key</label>
              <span class="provider-key-status" data-role="api-key-status">${escapeHtml(keyStatusText)}</span>
            </div>
            <input
              id="ai-provider-apikey"
              type="password"
              class="text-input"
              data-provider="api_key"
              value=""
              placeholder="${cfg.has_api_key ? "Leave blank to keep saved key" : "Optional (leave blank for local Ollama)"}"
              autocomplete="off"
              ${disabledAttr}
            />
          </div>
        </div>
        <div class="provider-key-row">
          <label class="provider-checkbox-row" for="ai-provider-enabled">
            <input
              id="ai-provider-enabled"
              type="checkbox"
              data-provider="enabled"
              ${cfg.enabled ? "checked" : ""}
              ${disabledAttr}
            />
            <span>Enable AI Feynman Gate provider</span>
          </label>
          <label class="provider-checkbox-row" for="ai-provider-clear-key">
            <input
              id="ai-provider-clear-key"
              type="checkbox"
              data-provider="clear_api_key"
              ${this.isSavingProvider || !cfg.has_api_key ? "disabled" : ""}
            />
            <span>Clear saved key</span>
          </label>
        </div>
        <div class="settings-actions">
          <button
            type="button"
            class="btn btn-primary"
            data-action="save-provider"
            ${disabledAttr}
          >${this.isSavingProvider ? "Saving…" : "Save Provider Config"}</button>
          ${
            this.providerSaveMessage
              ? `<span class="save-status saved">${escapeHtml(this.providerSaveMessage)}</span>`
              : ""
          }
        </div>
      </div>
    `;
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
                      ${this.isSavingSchedule ? "disabled" : ""}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      class="text-input"
                      data-field="course_label"
                      data-weekday="${entry.weekday}"
                      value="${escapeHtml(entry.course_label)}"
                      ${this.isSavingSchedule ? "disabled" : ""}
                    />
                  </td>
                </tr>
              `,
              )
              .join("")}
          </tbody>
        </table>
        <div class="settings-actions">
          <button type="button" class="btn btn-primary" data-action="save-schedule" ${this.isSavingSchedule ? "disabled" : ""}>
            ${this.isSavingSchedule ? "Saving…" : "Save Schedule"}
          </button>
          ${
            this.scheduleSaveMessage
              ? `<span class="save-status saved">${escapeHtml(this.scheduleSaveMessage)}</span>`
              : ""
          }
        </div>
      `;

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
          <h2 class="panel-title">AI Feynman Gate Provider</h2>
          <span class="mono">Strict timeout with non-deadlocking fallback</span>
        </div>
        ${this.renderProviderSection()}
      </div>
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Phase 3 Stub Status</h2>
          <span class="mono">Read-only status (NOT_IMPLEMENTED)</span>
        </div>
        <div class="stub-grid">
          <div class="stub-card">
            <div class="stub-title">Phase 3 · 20:00 Deadline Blocker</div>
            <button type="button" class="btn btn-sm" data-action="stub-blocker">Check Status</button>
            <div data-stub-output="blocker">${this.renderStubMarkup("blocker")}</div>
          </div>
          <div class="stub-card">
            <div class="stub-title">Phase 3 · LAN Sync</div>
            <button type="button" class="btn btn-sm" data-action="stub-lan">Check Status</button>
            <div data-stub-output="lan">${this.renderStubMarkup("lan")}</div>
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

  private collectProviderConfig(): AiProviderConfigInput | null {
    const kindEl = this.el.querySelector<HTMLSelectElement>("select[data-provider='provider_kind']");
    const endpointEl = this.el.querySelector<HTMLInputElement>("input[data-provider='endpoint_url']");
    const modelEl = this.el.querySelector<HTMLInputElement>("input[data-provider='model']");
    const timeoutEl = this.el.querySelector<HTMLInputElement>("input[data-provider='timeout_ms']");
    const apiKeyEl = this.el.querySelector<HTMLInputElement>("input[data-provider='api_key']");
    const clearKeyEl = this.el.querySelector<HTMLInputElement>("input[data-provider='clear_api_key']");
    const enabledEl = this.el.querySelector<HTMLInputElement>("input[data-provider='enabled']");

    const rawKind = kindEl?.value ?? "ollama";
    const provider_kind: AiProviderKind =
      rawKind === "openai_compatible" || rawKind === "deterministic_local" ? rawKind : "ollama";
    const endpoint_url = (endpointEl?.value ?? "").trim();
    const model = (modelEl?.value ?? "").trim();
    const timeout_ms = Number(timeoutEl?.value ?? "");

    if (!Number.isFinite(timeout_ms) || !Number.isInteger(timeout_ms) || timeout_ms < 1000) {
      this.callbacks.onError("Timeout must be an integer of at least 1000 ms.");
      return null;
    }

    if (provider_kind !== "deterministic_local" && !endpoint_url) {
      this.callbacks.onError("Endpoint URL is required for remote or Ollama providers.");
      return null;
    }

    if (!model) {
      this.callbacks.onError("Model name is required.");
      return null;
    }

    const enteredKey = (apiKeyEl?.value ?? "").trim();
    const clear_api_key = Boolean(clearKeyEl?.checked);

    const payload: AiProviderConfigInput = {
      provider_kind,
      endpoint_url,
      model,
      timeout_ms,
      clear_api_key,
      enabled: Boolean(enabledEl?.checked),
    };

    if (enteredKey.length > 0 && !clear_api_key) {
      payload.api_key = enteredKey;
    }

    return payload;
  }

  private updateStubSlot(key: string): void {
    const slot = this.el.querySelector<HTMLElement>(`[data-stub-output="${key}"]`);
    if (slot) {
      slot.innerHTML = this.renderStubMarkup(key);
    }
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
      this.isSavingSchedule = true;
      this.scheduleSaveMessage = "";
      this.render();
      try {
        const saved = await this.callbacks.onSaveSchedule(collected);
        this.entries = [...saved].sort((a, b) => a.weekday - b.weekday);
        this.scheduleSaveMessage = "Schedule saved and Today view refreshed.";
      } catch {
        /* Error already surfaced via host banner */
      } finally {
        this.isSavingSchedule = false;
        this.render();
      }
      return;
    }

    if (action === "save-provider") {
      const config = this.collectProviderConfig();
      if (!config) return;
      this.isSavingProvider = true;
      this.providerSaveMessage = "";
      this.render();
      try {
        this.providerConfig = await this.callbacks.onSaveAiProviderConfig(config);
        this.providerSaveMessage = "AI provider configuration saved.";
      } catch {
        /* Error already surfaced via host banner */
      } finally {
        this.isSavingProvider = false;
        this.render();
      }
      return;
    }

    try {
      if (action === "stub-blocker") {
        this.stubResults.blocker = await this.callbacks.onCheckDeadlineBlocker();
        this.updateStubSlot("blocker");
        return;
      }

      if (action === "stub-lan") {
        this.stubResults.lan = await this.callbacks.onCheckLanSyncStatus();
        this.updateStubSlot("lan");
      }
    } catch {
      /* Error already surfaced via host banner */
    }
  }
}
