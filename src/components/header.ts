import { MODE_MINUTES, type SessionMode, type TodayContext } from "../types/contract";
import { formatTermWindow, getWeekdayName, getWeekdayShortName } from "../utils/date";
import { escapeHtml } from "../utils/html";

export type ActiveTab = "today" | "archive" | "settings";

export interface HeaderCallbacks {
  onTabChange: (tab: ActiveTab) => void;
  onModeChange: (mode: SessionMode) => void;
}

const MODES: readonly { mode: SessionMode; label: string }[] = [
  { mode: "FULL", label: `FULL ${MODE_MINUTES.FULL}m` },
  { mode: "FLOOR", label: `FLOOR ${MODE_MINUTES.FLOOR}m` },
  { mode: "RE_ENTRY", label: `RE_ENTRY ${MODE_MINUTES.RE_ENTRY}m` },
];

export class HeaderComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: HeaderCallbacks;

  constructor(callbacks: HeaderCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("header");
    this.el.className = "app-header";
    this.el.addEventListener("click", (event) => this.handleClick(event));
  }

  getElement(): HTMLElement {
    return this.el;
  }

  render(ctx: TodayContext, activeTab: ActiveTab): void {
    const { session } = ctx;
    const isTerminal = session.status === "DONE" || session.status === "SKIPPED";
    const statusClass = `status-${session.status.toLowerCase()}`;
    const weekdayName = getWeekdayName(ctx.weekday);
    const termWindow = formatTermWindow(ctx.term_start, ctx.term_end);

    const contextTags: string[] = [];
    if (session.date < ctx.term_start) {
      contextTags.push('<span class="context-tag">REST · NO DEADLINE</span>');
    }
    if (ctx.re_entry_auto_selected) {
      contextTags.push(
        `<span class="context-tag" title="Auto-selected 15-minute re-entry mode">RE-ENTRY AUTO-SELECTED</span>`,
      );
    }
    if (ctx.is_buffer_off) {
      contextTags.push(
        `<span class="context-tag context-tag-cyan" title="Mon–Fri completed; Saturday buffer day is off">BUFFER DAY OFF</span>`,
      );
    } else if (ctx.buffer_source_weekday !== null) {
      const sourceDay = getWeekdayShortName(ctx.buffer_source_weekday);
      contextTags.push(
        `<span class="context-tag context-tag-cyan">OPTIONAL BUFFER: ${escapeHtml(sourceDay.toUpperCase())}</span>`,
      );
    }

    const modeButtons = MODES.map(({ mode, label }) => {
      const active = session.mode === mode ? "active" : "";
      const reentryCls = mode === "RE_ENTRY" ? "mode-reentry" : "";
      return `<button
        type="button"
        class="mode-btn ${reentryCls} ${active}"
        data-mode="${mode}"
        aria-pressed="${session.mode === mode}"
        ${isTerminal ? "disabled" : ""}
      >${escapeHtml(label)}</button>`;
    }).join("");

    const tabs: readonly { id: ActiveTab; label: string }[] = [
      { id: "today", label: "Today" },
      { id: "archive", label: "Archive" },
      { id: "settings", label: "Settings" },
    ];

    const tabButtons = tabs
      .map(
        ({ id, label }) => `<button
          type="button"
          role="tab"
          class="tab-btn ${activeTab === id ? "active" : ""}"
          aria-selected="${activeTab === id}"
          data-tab="${id}"
        >${escapeHtml(label)}</button>`,
      )
      .join("");

    this.el.innerHTML = `
      <div class="header-top-row">
        <div class="header-date-group">
          <span class="header-date">${escapeHtml(session.date)}</span>
          <span class="header-weekday">${escapeHtml(weekdayName)}</span>
          <span class="term-tag">${escapeHtml(termWindow)}</span>
        </div>
        <nav class="tab-bar" role="tablist" aria-label="Primary views">
          ${tabButtons}
        </nav>
      </div>
      <div class="header-course-row">
        <div class="course-identity">
          <span class="course-code">${escapeHtml(session.course)}</span>
          <span class="course-label">${escapeHtml(ctx.scheduled_label)}</span>
          <span class="status-pill ${statusClass}">${escapeHtml(session.status)}</span>
          ${contextTags.join("")}
        </div>
        <div class="mode-selector" role="group" aria-label="Session mode">
          ${modeButtons}
        </div>
      </div>
    `;
  }

  private handleClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const tabButton = target.closest<HTMLButtonElement>("button[data-tab]");
    if (tabButton) {
      const tab = tabButton.dataset.tab;
      if (tab === "today" || tab === "archive" || tab === "settings") {
        this.callbacks.onTabChange(tab);
      }
      return;
    }

    const modeButton = target.closest<HTMLButtonElement>("button[data-mode]");
    if (modeButton && !modeButton.disabled) {
      const mode = modeButton.dataset.mode;
      if (mode === "FULL" || mode === "FLOOR" || mode === "RE_ENTRY") {
        this.callbacks.onModeChange(mode);
      }
    }
  }
}
