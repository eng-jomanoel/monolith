import "./styles/theme.css";
import {
  aiFeynmanGateRun,
  deadlineBlockerArm,
  exportSessionsJson,
  exportSessionsMarkdown,
  formatIpcError,
  getAiProviderConfig,
  getArchiveSessions,
  getTodayContext,
  getWeeklySchedule,
  lanSyncStart,
  markSessionDone,
  readAttachmentDataUrl,
  removeSessionImage,
  saveSessionDraft,
  saveSessionImage,
  setSessionMode,
  startSession,
  updateAiProviderConfig,
  updateSessionTimer,
  updateWeeklySchedule,
} from "./api/ipc";
import { ArchiveTabComponent } from "./components/archiveTab";
import { BookmarkCardComponent } from "./components/bookmarkCard";
import { HeaderComponent, type ActiveTab } from "./components/header";
import { ReportPanelComponent } from "./components/reportPanel";
import { SettingsPanelComponent } from "./components/settingsPanel";
import { TimerPanelComponent } from "./components/timerPanel";
import type { SessionMode, SessionRecord, TodayContext } from "./types/contract";
import { escapeHtml } from "./utils/html";

class StudyTrackerApp {
  private readonly root: HTMLElement;
  private shellEl!: HTMLElement;
  private errorBannerEl!: HTMLElement;
  private errorMessageEl!: HTMLElement;
  private infoBannerEl!: HTMLElement;
  private infoMessageEl!: HTMLElement;
  private todayViewEl!: HTMLElement;

  private header!: HeaderComponent;
  private bookmarkCard!: BookmarkCardComponent;
  private timerPanel!: TimerPanelComponent;
  private reportPanel!: ReportPanelComponent;
  private archiveTab!: ArchiveTabComponent;
  private settingsPanel!: SettingsPanelComponent;

  private context: TodayContext | null = null;
  private activeTab: ActiveTab = "today";

  constructor(root: HTMLElement) {
    this.root = root;
  }

  async init(): Promise<void> {
    this.root.innerHTML = `<div class="loading-state">Loading UFPI 2027.1 Study Tracker…</div>`;
    try {
      const ctx = await getTodayContext();
      this.context = ctx;
      this.mountShell();
      this.renderContext(true);

      if (ctx.auto_archived_dates.length > 0) {
        this.showInfo(
          `Archived prior open session date(s) as SKIPPED: ${ctx.auto_archived_dates.join(", ")}.`,
        );
      }
    } catch (err: unknown) {
      this.root.innerHTML = `
        <div class="app-shell">
          <div class="banner banner-error" role="alert">
            <span>Failed to initialize session context: ${escapeHtml(formatIpcError(err))}</span>
          </div>
        </div>
      `;
    }
  }

  private mountShell(): void {
    this.shellEl = document.createElement("div");
    this.shellEl.className = "app-shell";

    this.errorBannerEl = document.createElement("div");
    this.errorBannerEl.className = "banner banner-error hidden";
    this.errorBannerEl.setAttribute("role", "alert");
    this.errorMessageEl = document.createElement("span");
    const dismissErrorBtn = document.createElement("button");
    dismissErrorBtn.type = "button";
    dismissErrorBtn.className = "banner-dismiss";
    dismissErrorBtn.textContent = "Dismiss";
    dismissErrorBtn.addEventListener("click", () => this.clearError());
    this.errorBannerEl.append(this.errorMessageEl, dismissErrorBtn);

    this.infoBannerEl = document.createElement("div");
    this.infoBannerEl.className = "banner banner-info hidden";
    this.infoBannerEl.setAttribute("role", "status");
    this.infoMessageEl = document.createElement("span");
    const dismissInfoBtn = document.createElement("button");
    dismissInfoBtn.type = "button";
    dismissInfoBtn.className = "banner-dismiss";
    dismissInfoBtn.textContent = "Dismiss";
    dismissInfoBtn.addEventListener("click", () => this.infoBannerEl.classList.add("hidden"));
    this.infoBannerEl.append(this.infoMessageEl, dismissInfoBtn);

    this.header = new HeaderComponent({
      onTabChange: (tab) => {
        void this.switchTab(tab);
      },
      onModeChange: (mode) => {
        void this.handleModeChange(mode);
      },
    });

    this.bookmarkCard = new BookmarkCardComponent();
    this.timerPanel = new TimerPanelComponent({
      onStartSession: async () => {
        try {
          const updated = await startSession();
          this.applySessionUpdate(updated);
          this.clearError();
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onUpdateTimer: async (actualMinutes) => {
        try {
          const updated = await updateSessionTimer(actualMinutes);
          this.applySessionUpdate(updated);
        } catch (err: unknown) {
          this.reportError(err);
        }
      },
    });

    this.reportPanel = new ReportPanelComponent({
      getElapsedMinutes: () => this.timerPanel.getElapsedMinutes(),
      onSaveDraft: async (payload) => {
        try {
          const updated = await saveSessionDraft(payload);
          this.applySessionUpdate(updated);
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onRunFeynmanGate: async (payload) => {
        try {
          const result = await aiFeynmanGateRun(payload);
          this.clearError();
          this.applySessionUpdate(result.session);
          if (result.feedback.verdict === "PASS") {
            this.showInfo("Feynman Gate returned PASS. Ready to mark DONE.");
          } else if (result.feedback.verdict === "UNAVAILABLE") {
            this.showInfo(
              "Feynman Gate unavailable — fallback checklist loaded. Manual override remains available.",
            );
          }
          return result;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onMarkDone: async (payload) => {
        try {
          const updated = await markSessionDone(payload);
          this.clearError();
          this.applySessionUpdate(updated, true);
          this.showInfo(`Session ${updated.date} marked DONE.`);
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onSaveImage: async (payload) => {
        try {
          const updated = await saveSessionImage(payload);
          this.clearError();
          this.applySessionUpdate(updated);
        } catch (err: unknown) {
          this.reportError(err);
        }
      },
      onRemoveImage: async (payload) => {
        try {
          const updated = await removeSessionImage(payload);
          this.clearError();
          this.applySessionUpdate(updated);
        } catch (err: unknown) {
          this.reportError(err);
        }
      },
      onReadAttachmentDataUrl: async (storedPath) => {
        return readAttachmentDataUrl(storedPath);
      },
      onError: (message) => {
        this.showError(message);
      },
    });

    this.todayViewEl = document.createElement("main");
    this.todayViewEl.className = "today-view";
    const topGrid = document.createElement("div");
    topGrid.className = "today-top-grid";
    topGrid.append(this.bookmarkCard.getElement(), this.timerPanel.getElement());
    this.todayViewEl.append(topGrid, this.reportPanel.getElement());

    this.archiveTab = new ArchiveTabComponent({
      onLoadArchive: async () => {
        try {
          return await getArchiveSessions();
        } catch (err: unknown) {
          this.reportError(err);
          return [];
        }
      },
      onExportJson: async () => {
        try {
          const res = await exportSessionsJson();
          this.clearError();
          return res;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onExportMarkdown: async () => {
        try {
          const res = await exportSessionsMarkdown();
          this.clearError();
          return res;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onReadAttachmentDataUrl: (storedPath) => readAttachmentDataUrl(storedPath),
      onError: (message) => this.showError(message),
    });

    this.settingsPanel = new SettingsPanelComponent({
      onLoadSchedule: async () => {
        try {
          return await getWeeklySchedule();
        } catch (err: unknown) {
          this.reportError(err);
          return [];
        }
      },
      onSaveSchedule: async (entries) => {
        try {
          const saved = await updateWeeklySchedule(entries);
          this.clearError();
          await this.reloadTodayContext(false);
          return saved;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onLoadAiProviderConfig: async () => {
        try {
          return await getAiProviderConfig();
        } catch (err: unknown) {
          this.reportError(err);
          return {
            provider_kind: "ollama",
            endpoint_url: "http://127.0.0.1:11434",
            model: "qwen2.5:7b-instruct",
            timeout_ms: 25000,
            has_api_key: false,
            api_key_preview: "",
            enabled: true,
          };
        }
      },
      onSaveAiProviderConfig: async (config) => {
        try {
          const saved = await updateAiProviderConfig(config);
          this.clearError();
          return saved;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onCheckDeadlineBlocker: async () => {
        try {
          return await deadlineBlockerArm();
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onCheckLanSyncStatus: async () => {
        try {
          return await lanSyncStart();
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onError: (message) => this.showError(message),
    });

    this.shellEl.append(
      this.header.getElement(),
      this.errorBannerEl,
      this.infoBannerEl,
      this.todayViewEl,
      this.archiveTab.getElement(),
      this.settingsPanel.getElement(),
    );

    this.root.innerHTML = "";
    this.root.appendChild(this.shellEl);
  }

  private renderContext(forceReplaceFields = false): void {
    if (!this.context) return;
    this.header.render(this.context, this.activeTab);
    this.bookmarkCard.render(this.context);
    this.timerPanel.sync(this.context.session);
    this.reportPanel.sync(this.context.session, forceReplaceFields);

    this.todayViewEl.classList.toggle("hidden", this.activeTab !== "today");
    this.archiveTab.setVisible(this.activeTab === "archive");
    this.settingsPanel.setVisible(this.activeTab === "settings");
  }

  private applySessionUpdate(updated: SessionRecord, forceReplaceFields = false): void {
    if (!this.context) return;
    this.context = {
      ...this.context,
      session: updated,
    };
    this.header.render(this.context, this.activeTab);
    this.timerPanel.sync(updated);
    this.reportPanel.sync(updated, forceReplaceFields);
  }

  private async reloadTodayContext(forceReplaceFields: boolean): Promise<void> {
    const refreshed = await getTodayContext();
    this.context = refreshed;
    this.renderContext(forceReplaceFields);
  }

  private async switchTab(tab: ActiveTab): Promise<void> {
    this.activeTab = tab;
    this.renderContext(false);
    if (tab === "archive") {
      await this.archiveTab.refresh();
    } else if (tab === "settings") {
      await this.settingsPanel.refresh();
    }
  }

  private async handleModeChange(mode: SessionMode): Promise<void> {
    if (!this.context) return;
    try {
      const updated = await setSessionMode(mode);
      this.context = {
        ...this.context,
        session: updated,
        re_entry_auto_selected: mode === "RE_ENTRY" ? this.context.re_entry_auto_selected : false,
      };
      this.clearError();
      this.renderContext(false);
    } catch (err: unknown) {
      this.reportError(err);
    }
  }

  private reportError(err: unknown): void {
    this.showError(formatIpcError(err));
  }

  private showError(message: string): void {
    this.errorMessageEl.textContent = message;
    this.errorBannerEl.classList.remove("hidden");
  }

  private clearError(): void {
    this.errorMessageEl.textContent = "";
    this.errorBannerEl.classList.add("hidden");
  }

  private showInfo(message: string): void {
    this.infoMessageEl.textContent = message;
    this.infoBannerEl.classList.remove("hidden");
  }
}

const root = document.getElementById("app");
if (!root) {
  throw new Error("Missing #app mount node.");
}

const app = new StudyTrackerApp(root);
void app.init();
