import "./styles/theme.css";
import {
  aiFeynmanGateRun,
  deadlineBlockerArm,
  deadlineBlockerAuditLog,
  deadlineBlockerBypass,
  deadlineBlockerStatus,
  deadlineBlockerUpdateConfig,
  exportSessionsJson,
  exportSessionsMarkdown,
  formatIpcError,
  getAiProviderConfig,
  getArchiveSessions,
  getTodayContext,
  getWeeklySchedule,
  lanSyncInboxList,
  lanSyncRotateToken,
  lanSyncStart,
  lanSyncStatus,
  lanSyncStop,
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
import { BlockerBannerComponent } from "./components/blockerBanner";
import { BookmarkCardComponent } from "./components/bookmarkCard";
import { HeaderComponent, type ActiveTab } from "./components/header";
import { ReportPanelComponent } from "./components/reportPanel";
import { SettingsPanelComponent } from "./components/settingsPanel";
import { TimerPanelComponent } from "./components/timerPanel";
import type { SessionMode, SessionRecord, TodayContext } from "./types/contract";
import { escapeHtml } from "./utils/html";

const PHASE3_POLL_INTERVAL_MS = 30_000;

class StudyTrackerApp {
  private readonly root: HTMLElement;
  private shellEl!: HTMLElement;
  private errorBannerEl!: HTMLElement;
  private errorMessageEl!: HTMLElement;
  private infoBannerEl!: HTMLElement;
  private infoMessageEl!: HTMLElement;
  private todayViewEl!: HTMLElement;

  private header!: HeaderComponent;
  private blockerBanner!: BlockerBannerComponent;
  private bookmarkCard!: BookmarkCardComponent;
  private timerPanel!: TimerPanelComponent;
  private reportPanel!: ReportPanelComponent;
  private archiveTab!: ArchiveTabComponent;
  private settingsPanel!: SettingsPanelComponent;

  private context: TodayContext | null = null;
  private activeTab: ActiveTab = "today";
  private pollTimer: number | null = null;
  private lastInboxCount: number | null = null;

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
      await this.pollPhase3Status();
      this.startPolling();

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

  private startPolling(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
    }
    const resume = () => {
      if (!document.hidden) {
        this.timerPanel.reconcile();
        void this.pollPhase3Status();
      }
    };
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("pagehide", () => this.timerPanel.dispose());
    document.addEventListener("visibilitychange", resume);
    this.pollTimer = window.setInterval(() => {
      void this.pollPhase3Status();
    }, PHASE3_POLL_INTERVAL_MS);
  }

  private async pollPhase3Status(): Promise<void> {
    const [blockerResult, lanResult] = await Promise.allSettled([
      deadlineBlockerStatus(),
      lanSyncStatus(),
    ]);

    if (blockerResult.status === "fulfilled") {
      if (this.context && blockerResult.value.date !== this.context.session.date) {
        try {
          await this.reloadTodayContext(false);
        } catch (err) {
          this.reportError(err);
          return;
        }
      }
      this.blockerBanner.sync(blockerResult.value);
      this.settingsPanel.syncBlockerStatus(blockerResult.value);
    }

    if (lanResult.status === "fulfilled") {
      const lanStatus = lanResult.value;
      const prevCount = this.lastInboxCount;
      this.lastInboxCount = lanStatus.inbox_count;
      this.settingsPanel.syncLanSyncStatus(lanStatus);

      if (prevCount !== null && lanStatus.inbox_count > prevCount) {
        try {
          await this.reloadTodayContext(false);
        } catch {
          /* Best-effort sync refresh */
        }
        if (this.activeTab === "settings") {
          void this.settingsPanel.refreshLanInbox();
        }
      }
    }
  }

  private async refreshBlockerStatusNow(): Promise<void> {
    try {
      const status = await deadlineBlockerStatus();
      this.blockerBanner.sync(status);
      this.settingsPanel.syncBlockerStatus(status);
    } catch {
      /* Keep primary session action non-blocking if status poll fails */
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

    this.blockerBanner = new BlockerBannerComponent({
      onBypass: async (payload) => {
        const result = await deadlineBlockerBypass(payload);
        this.clearError();
        this.applySessionUpdate(result.session);
        this.blockerBanner.sync(result.blocker_status);
        this.settingsPanel.syncBlockerStatus(result.blocker_status);
        try {
          const audit = await deadlineBlockerAuditLog();
          this.settingsPanel.setBlockerAuditLog(audit);
        } catch {
          /* Audit table refreshes on next Settings open */
        }
        await this.refreshBlockerStatusNow();
        this.showInfo(`Emergency bypass logged for ${result.session.date}.`);
        return result;
      },
    });

    this.bookmarkCard = new BookmarkCardComponent();
    this.timerPanel = new TimerPanelComponent({
      onDayChanged: () => { void this.pollPhase3Status(); },
      onStartSession: async () => {
        try {
          const updated = await startSession(this.context?.session.date);
          this.applySessionUpdate(updated);
          this.clearError();
          void this.refreshBlockerStatusNow();
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onUpdateTimer: async (actualMinutes) => {
        try {
          const updated = await updateSessionTimer(actualMinutes, this.context?.session.date);
          const current = this.context?.session;
          // A late timer reply must not replace newer feedback or reopen a completed session.
          if (current && current.date === updated.date && current.status === "IN_PROGRESS") {
            current.actual_minutes = Math.max(current.actual_minutes, updated.actual_minutes);
          }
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
          void this.refreshBlockerStatusNow();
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
      onLoadBlockerStatus: async () => {
        try {
          const status = await deadlineBlockerStatus();
          this.blockerBanner.sync(status);
          return status;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onLoadBlockerAuditLog: async () => {
        try {
          return await deadlineBlockerAuditLog();
        } catch (err: unknown) {
          this.reportError(err);
          return [];
        }
      },
      onSaveBlockerConfig: async (config) => {
        try {
          const saved = await deadlineBlockerUpdateConfig(config);
          this.clearError();
          return saved;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onArmBlockerNow: async (dryRun) => {
        try {
          const status = await deadlineBlockerArm(
            dryRun === undefined ? undefined : { dry_run: dryRun },
          );
          this.clearError();
          this.blockerBanner.sync(status);
          return status;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onLoadLanSyncStatus: async () => {
        try {
          const status = await lanSyncStatus();
          this.lastInboxCount = status.inbox_count;
          return status;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onStartLanSync: async (port) => {
        try {
          const status = await lanSyncStart(port === undefined ? undefined : { port });
          this.lastInboxCount = status.inbox_count;
          this.clearError();
          return status;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onStopLanSync: async () => {
        try {
          const status = await lanSyncStop();
          this.clearError();
          return status;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onRotateLanSyncToken: async () => {
        try {
          const status = await lanSyncRotateToken();
          this.clearError();
          return status;
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onLoadLanInbox: async () => {
        try {
          return await lanSyncInboxList();
        } catch (err: unknown) {
          this.reportError(err);
          return [];
        }
      },
      onReadAttachmentDataUrl: async (storedPath) => {
        try {
          return await readAttachmentDataUrl(storedPath);
        } catch (err: unknown) {
          this.reportError(err);
          throw err;
        }
      },
      onError: (message) => this.showError(message),
    });

    this.shellEl.append(
      this.header.getElement(),
      this.blockerBanner.getElement(),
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
    if (!this.context || this.context.session.date !== updated.date) return;
    this.context = {
      ...this.context,
      session: updated,
    };
    this.header.render(this.context, this.activeTab);
    this.timerPanel.sync(updated);
    this.reportPanel.sync(updated, forceReplaceFields);
  }

  private async reloadTodayContext(forceReplaceFields: boolean): Promise<void> {
    const previous = this.context?.session.date;
    const refreshed = await getTodayContext();
    if (previous !== this.context?.session.date) return;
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
      const updated = await setSessionMode(mode, this.context.session.date);
      if (updated.date !== this.context.session.date) return;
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
