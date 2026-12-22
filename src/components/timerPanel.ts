import type { SessionRecord } from "../types/contract";
import { formatCountdown } from "../utils/date";
import { escapeHtml } from "../utils/html";

export interface TimerCallbacks {
  onStartSession: () => Promise<void>;
  onDayChanged?: () => void;
  onUpdateTimer: (actualMinutes: number) => Promise<void>;
}

const SYNC_INTERVAL_SECONDS = 30;
const CHECKPOINT = "monolith.timer.v1";

function playHardStopBeep(): void {
  try {
    const audioCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!audioCtor) return;

    const ctx = new audioCtor();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.65);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.7);
    osc.addEventListener("ended", () => {
      void ctx.close().catch(() => {
        /* ignore audio close errors */
      });
    });
  } catch {
    /* Gracefully ignore when Web Audio API is unavailable */
  }
}

export class TimerPanelComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: TimerCallbacks;

  private sessionDate = "";
  private sessionMode = "";
  private targetMinutes = 90;
  private elapsedMs = 0;
  private lastSample = 0;
  private lastSavedSecond = -1;

  private get elapsedSeconds(): number {
    return Math.floor(this.elapsedMs / 1000);
  }
  private status: SessionRecord["status"] = "PENDING";
  private isRunning = false;
  private isBusy = false;
  private hasAlerted = false;
  private syncedThrough = 0;
  private intervalId: number | null = null;

  constructor(callbacks: TimerCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("section");
    this.el.className = "panel timer-panel";
    this.el.setAttribute("aria-label", "Session timer");
    this.el.addEventListener("click", (event) => {
      void this.handleClick(event);
    });
  }

  getElement(): HTMLElement {
    return this.el;
  }

  getElapsedMinutes(): number {
    this.sample();
    return Math.floor(this.elapsedSeconds / 60);
  }

  // The interval only repaints. Account for sleep and delayed callbacks from
  // the clock, and never subtract study time on a backwards clock adjustment.
  private sample(): void {
    if (!this.isRunning) return;
    const now = Date.now();
    if (new Date(now).toDateString() !== new Date(this.lastSample).toDateString()) {
      // Rust resolves the new session. Never charge overnight sleep to either day.
      this.isRunning = false;
      this.clearTicker();
      this.callbacks.onDayChanged?.();
      return;
    }
    const delta = Math.max(0, now - this.lastSample);
    this.lastSample = now;
    const remaining = Math.max(0, this.targetMinutes * 60_000 - this.elapsedMs);
    this.elapsedMs += Math.min(delta, remaining);
  }

  private restore(date: string): number {
    try {
      const saved = JSON.parse(localStorage.getItem(CHECKPOINT) ?? "null");
      if (saved?.date === date && Number.isSafeInteger(saved.ms) &&
          saved.ms >= 0 && saved.ms <= 90 * 60_000) return saved.ms;
    } catch {
      // SQLite remains authoritative when WebView storage is unavailable.
    }
    return 0;
  }

  private checkpoint(force = false): void {
    if (this.status !== "IN_PROGRESS" || (!force && this.lastSavedSecond === this.elapsedSeconds)) return;
    try {
      localStorage.setItem(CHECKPOINT, JSON.stringify({ date: this.sessionDate, ms: this.elapsedMs }));
      this.lastSavedSecond = this.elapsedSeconds;
    } catch {
      // The regular Rust persistence path is independent of this cache.
    }
  }

  reconcile(): void {
    if (this.isRunning) this.tick();
  }

  sync(session: SessionRecord): void {
    const newDay = this.sessionDate !== session.date;
    if (newDay) {
      this.clearTicker();
      this.isRunning = false;
      this.lastSavedSecond = -1;
      this.elapsedMs = session.status === "IN_PROGRESS" ? this.restore(session.date) : 0;
      this.syncedThrough = session.actual_minutes * 60;
    } else {
      this.sample();
    }
    this.sessionDate = session.date;
    this.sessionMode = session.mode;
    this.targetMinutes = session.target_minutes;
    this.status = session.status;
    const persisted = Math.max(0, session.actual_minutes * 60_000);
    if (this.isTerminal() || this.status === "PENDING") {
      this.clearTicker();
      this.isRunning = false;
      this.elapsedMs = persisted;
      try { localStorage.removeItem(CHECKPOINT); } catch { /* Optional cache */ }
    } else {
      this.elapsedMs = Math.max(this.elapsedMs, persisted);
    }
    if (this.elapsedSeconds < this.targetMinutes * 60) this.hasAlerted = false;
    if (this.isRunning && this.getRemainingSeconds() === 0) this.tick();
    else this.render();
  }

  dispose(): void {
    this.sample();
    this.checkpoint(true);
    this.isRunning = false;
    this.clearTicker();
  }

  private isTerminal(): boolean {
    return this.status === "DONE" || this.status === "SKIPPED";
  }

  private getRemainingSeconds(): number {
    return Math.max(0, this.targetMinutes * 60 - this.elapsedSeconds);
  }

  private getProgressPercent(): number {
    const total = this.targetMinutes * 60;
    if (total <= 0) return 100;
    return Math.min(100, Math.max(0, (this.elapsedSeconds / total) * 100));
  }

  private render(): void {
    const remaining = this.getRemainingSeconds();
    const expired = remaining === 0 && this.targetMinutes > 0;
    const terminal = this.isTerminal();
    const readoutClasses = ["timer-readout"];
    if (this.isRunning) readoutClasses.push("timer-running");
    if (expired) readoutClasses.push("timer-expired");

    const pct = this.getProgressPercent();
    const elapsedMin = Math.floor(this.elapsedSeconds / 60);

    const alertHtml = expired
      ? `<div class="timer-alert" role="alert">HARD STOP — 00:00 reached (${escapeHtml(String(this.targetMinutes))} min target complete). Write your next problem pointer and mark DONE.</div>`
      : "";

    this.el.innerHTML = `
      <div class="panel-header">
        <h2 class="panel-title">Timer</h2>
        <span class="mono">${escapeHtml(this.sessionMode)} · ${this.targetMinutes} min</span>
      </div>
      <div class="timer-display-row">
        <div class="${readoutClasses.join(" ")}" aria-live="off">${formatCountdown(remaining)}</div>
        <div class="timer-meta">
          <div>Elapsed: ${elapsedMin}m</div>
          <div>${this.isRunning ? "Running" : terminal ? "Locked" : "Paused"}</div>
        </div>
      </div>
      <div class="timer-progress" aria-hidden="true">
        <div class="timer-progress-bar ${expired ? "expired" : ""}" style="width: ${pct.toFixed(1)}%"></div>
      </div>
      <div class="timer-controls">
        <button
          type="button"
          class="btn btn-primary"
          data-action="start"
          ${terminal || this.isRunning || expired || this.isBusy ? "disabled" : ""}
        >Start</button>
        <button
          type="button"
          class="btn"
          data-action="pause"
          ${terminal || !this.isRunning || this.isBusy ? "disabled" : ""}
        >Pause</button>
        <button
          type="button"
          class="btn btn-danger"
          data-action="stop"
          ${terminal || (!this.isRunning && this.elapsedSeconds === 0) || this.isBusy ? "disabled" : ""}
        >Stop</button>
      </div>
      ${alertHtml}
    `;
  }

  private async handleClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const btn = target.closest<HTMLButtonElement>("button[data-action]");
    if (!btn || btn.disabled) return;

    const action = btn.dataset.action;
    if (action === "start") {
      await this.start();
    } else if (action === "pause") {
      await this.stop();
    } else if (action === "stop") {
      await this.stop();
    }
  }

  private async start(): Promise<void> {
    if (this.isRunning || this.isTerminal() || this.isBusy) return;
    this.isBusy = true;
    this.render();
    try {
      const day = this.sessionDate;
      await this.callbacks.onStartSession();
      if (this.isTerminal() || day !== this.sessionDate) return;
      if (this.getRemainingSeconds() === 0) return;
      this.lastSample = Date.now();
      this.isRunning = true;
      this.syncedThrough = this.elapsedSeconds;
      this.checkpoint(true);
      this.clearTicker();
      this.intervalId = window.setInterval(() => this.tick(), 1000);
    } catch {
      /* Error already surfaced via host banner */
    } finally {
      this.isBusy = false;
      this.render();
    }
  }

  private async stop(): Promise<void> {
    if (this.isTerminal() || this.isBusy) return;
    const wasRunning = this.isRunning;
    this.sample();
    if (wasRunning && !this.isRunning) return;
    this.checkpoint(true);
    this.clearTicker();
    this.isRunning = false;
    this.isBusy = true;
    this.render();
    try {
      await this.callbacks.onUpdateTimer(this.getElapsedMinutes());
    } finally {
      this.isBusy = false;
      this.render();
    }
  }

  private tick(): void {
    if (!this.isRunning || this.isTerminal()) {
      this.clearTicker();
      this.isRunning = false;
      this.render();
      return;
    }

    this.sample();
    if (!this.isRunning) {
      this.render();
      return;
    }
    this.checkpoint();
    if (this.getRemainingSeconds() === 0) {
      this.clearTicker();
      this.isRunning = false;
      if (!this.hasAlerted) {
        this.hasAlerted = true;
        playHardStopBeep();
      }
      this.render();
      void this.callbacks.onUpdateTimer(this.getElapsedMinutes());
      return;
    }

    if (this.elapsedSeconds - this.syncedThrough >= SYNC_INTERVAL_SECONDS) {
      this.syncedThrough = this.elapsedSeconds;
      void this.callbacks.onUpdateTimer(this.getElapsedMinutes());
    }

    this.render();
  }

  private clearTicker(): void {
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }
}
