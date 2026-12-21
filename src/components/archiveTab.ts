import type { ExportResult, SessionRecord } from "../types/contract";
import { formatTimestamp } from "../utils/date";
import { escapeHtml, formatFileSize } from "../utils/html";
import {
  copyTextToClipboard,
  parseFeynmanFeedback,
  renderVerdictPill,
} from "./feynmanGatePanel";
import { openImageLightbox } from "./lightbox";
import { renderReportMarkup } from "./reportPanel";

export interface ArchiveTabCallbacks {
  onLoadArchive: () => Promise<SessionRecord[]>;
  onExportJson: () => Promise<ExportResult>;
  onExportMarkdown: () => Promise<ExportResult>;
  onReadAttachmentDataUrl: (storedPath: string) => Promise<string>;
  onError: (message: string) => void;
}

export class ArchiveTabComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: ArchiveTabCallbacks;

  private sessions: SessionRecord[] = [];
  private lastExport: ExportResult | null = null;
  private isLoading = false;
  private isExporting = false;
  private readonly thumbCache = new Map<string, string>();
  private readonly thumbInFlight = new Set<string>();

  constructor(callbacks: ArchiveTabCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("section");
    this.el.className = "archive-view hidden";
    this.el.setAttribute("aria-label", "Session archive");
    this.el.addEventListener("click", (event) => {
      void this.handleClick(event);
    });
    this.el.addEventListener(
      "toggle",
      (event) => {
        const target = event.target;
        if (target instanceof HTMLDetailsElement && target.open) {
          const date = target.dataset.date;
          const record = this.sessions.find((s) => s.date === date);
          if (record) {
            this.hydrateSessionThumbs(record, target);
          }
        }
      },
      true,
    );
  }

  getElement(): HTMLElement {
    return this.el;
  }

  setVisible(visible: boolean): void {
    this.el.classList.toggle("hidden", !visible);
  }

  async refresh(): Promise<void> {
    this.isLoading = true;
    this.render();
    try {
      this.sessions = await this.callbacks.onLoadArchive();
    } finally {
      this.isLoading = false;
      this.render();
    }
  }

  private render(): void {
    const exportBanner = this.lastExport
      ? `
        <div class="export-result" role="status">
          <div><strong>Export saved (${escapeHtml(this.lastExport.format)})</strong></div>
          <div>File: ${escapeHtml(this.lastExport.file_path)}</div>
          <div>Sessions: ${this.lastExport.session_count} · At: ${escapeHtml(formatTimestamp(this.lastExport.exported_at))}</div>
        </div>
      `
      : "";

    let listHtml: string;
    if (this.isLoading) {
      listHtml = `<div class="empty-state">Loading archive…</div>`;
    } else if (this.sessions.length === 0) {
      listHtml = `<div class="empty-state">No archived sessions recorded yet.</div>`;
    } else {
      listHtml = `<div class="archive-list">${this.sessions.map((s) => this.renderSessionRow(s)).join("")}</div>`;
    }

    this.el.innerHTML = `
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Archive Export</h2>
          <div class="export-actions">
            <button type="button" class="btn btn-sm" data-action="export-json" ${this.isExporting ? "disabled" : ""}>Export JSON</button>
            <button type="button" class="btn btn-sm" data-action="export-md" ${this.isExporting ? "disabled" : ""}>Export Markdown</button>
            <button type="button" class="btn btn-sm" data-action="refresh-archive" ${this.isLoading ? "disabled" : ""}>Refresh</button>
          </div>
        </div>
        ${exportBanner}
      </div>
      <div class="panel">
        <div class="panel-header">
          <h2 class="panel-title">Historical Sessions</h2>
          <span class="mono">${this.sessions.length} record${this.sessions.length === 1 ? "" : "s"}</span>
        </div>
        ${listHtml}
      </div>
    `;
  }

  private renderFeynmanSection(session: SessionRecord): string {
    const parsed = parseFeynmanFeedback(session.ai_feedback);
    const hasOverride = session.bypass_used === 1;
    const hasRawFeedback = session.ai_feedback.trim().length > 0;

    if (session.ai_verdict === "NOT_RUN" && !hasRawFeedback && !hasOverride) {
      return "";
    }

    const overridePill = hasOverride ? `<span class="override-pill">OVERRIDE</span>` : "";

    const metaParts: string[] = [];
    if (parsed) {
      if (parsed.provider_kind) metaParts.push(`Provider: ${escapeHtml(parsed.provider_kind)}`);
      if (parsed.model) metaParts.push(`Model: ${escapeHtml(parsed.model)}`);
      if (parsed.attempt_number > 0) metaParts.push(`Attempt: ${parsed.attempt_number}`);
      if (parsed.evaluated_at) {
        metaParts.push(`At: ${escapeHtml(formatTimestamp(parsed.evaluated_at))}`);
      }
    }

    const summaryHtml = parsed?.summary.trim()
      ? `<p class="feynman-summary">${escapeHtml(parsed.summary)}</p>`
      : !parsed && hasRawFeedback
        ? `<p class="feynman-summary">${escapeHtml(session.ai_feedback.trim())}</p>`
        : "";

    const fallbackHtml =
      parsed?.fallback_reason && parsed.fallback_reason.trim()
        ? `<div class="feynman-callout fallback-box">
            <div class="feynman-callout-title">Fallback Reason</div>
            <p class="feynman-summary">${escapeHtml(parsed.fallback_reason)}</p>
          </div>`
        : "";

    const missingHtml =
      parsed && parsed.missing_points.length > 0
        ? `<div class="feynman-callout-title">Missing Points</div>
           <ul class="feynman-list">${parsed.missing_points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join("")}</ul>`
        : "";

    const syntaxHtml =
      parsed && parsed.syntax_notes.length > 0
        ? `<div class="feynman-callout syntax-notes-box">
            <div class="feynman-callout-title">Syntax Notes (Non-blocking)</div>
            <ul class="feynman-list">${parsed.syntax_notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>
          </div>`
        : "";

    const overrideReasonText = parsed?.override_reason?.trim() ?? "";
    const overrideHtml =
      hasOverride || overrideReasonText
        ? `<div class="archive-meta-row">
            <span>Override: <strong>${hasOverride ? "Manual override used" : "None"}</strong></span>
            ${overrideReasonText ? `<span>Reason: <strong>${escapeHtml(overrideReasonText)}</strong></span>` : ""}
          </div>`
        : "";

    const igDraft = parsed?.ig_draft_line?.trim() ?? "";
    const igDraftHtml = igDraft
      ? `<div class="feynman-callout ig-draft-card">
          <div class="ig-draft-header">
            <span class="ig-draft-title">@eng.jomanoel Draft Line</span>
            <div class="ig-draft-actions">
              <span class="ig-copy-feedback hidden" data-role="archive-copy-feedback" role="status"></span>
              <button
                type="button"
                class="btn btn-sm"
                data-action="archive-copy-draft"
                data-date="${escapeHtml(session.date)}"
              >Copy Draft</button>
            </div>
          </div>
          <pre class="ig-draft-text">${escapeHtml(igDraft)}</pre>
        </div>`
      : "";

    return `
      <div class="archive-feynman-section">
        <div class="archive-meta-row">
          <span>AI Gate:</span>
          ${renderVerdictPill(session.ai_verdict)}
          ${overridePill}
          ${metaParts.length > 0 ? `<span>${metaParts.join(" · ")}</span>` : ""}
        </div>
        ${summaryHtml}
        ${fallbackHtml}
        ${missingHtml}
        ${syntaxHtml}
        ${overrideHtml}
        ${igDraftHtml}
      </div>
    `;
  }

  private renderSessionRow(session: SessionRecord): string {
    const statusCls = `status-${session.status.toLowerCase()}`;
    const pointerText = session.next_problem_pointer.trim()
      ? escapeHtml(session.next_problem_pointer)
      : "<em>None</em>";
    const overridePill =
      session.bypass_used === 1 ? `<span class="override-pill">OVERRIDE</span>` : "";

    const imagesHtml =
      session.attached_images.length > 0
        ? `
          <div class="thumb-grid" data-archive-thumbs="${escapeHtml(session.date)}">
            ${session.attached_images
              .map((img) => {
                const cached = this.thumbCache.get(img.stored_path);
                return `
                  <div class="thumb-card">
                    <button
                      type="button"
                      class="thumb-preview-btn"
                      data-action="archive-open-image"
                      data-path="${escapeHtml(img.stored_path)}"
                      data-filename="${escapeHtml(img.filename)}"
                      ${cached ? "" : "disabled"}
                    >
                      ${
                        cached
                          ? `<img class="thumb-img" src="${escapeHtml(cached)}" alt="${escapeHtml(img.filename)}" />`
                          : `<span class="thumb-loading">Open to load…</span>`
                      }
                    </button>
                    <div class="thumb-footer">
                      <div class="thumb-info">
                        <span class="thumb-name">${escapeHtml(img.filename)}</span>
                        <span class="thumb-size">${escapeHtml(formatFileSize(img.size_bytes))}</span>
                      </div>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        `
        : "";

    return `
      <details class="archive-item" data-date="${escapeHtml(session.date)}">
        <summary class="archive-summary">
          <div class="archive-summary-left">
            <span class="mono">${escapeHtml(session.date)}</span>
            <span class="course-code">${escapeHtml(session.course)}</span>
            <span class="status-pill ${statusCls}">${escapeHtml(session.status)}</span>
            ${renderVerdictPill(session.ai_verdict)}
            ${overridePill}
          </div>
          <div class="archive-summary-right">
            <span>${escapeHtml(session.mode)}</span>
            <span>${session.actual_minutes}/${session.target_minutes}m</span>
            <span>${escapeHtml(session.report_syntax)}</span>
          </div>
        </summary>
        <div class="archive-body">
          <div class="archive-meta-row">
            <span>Pointer: <strong>${pointerText}</strong></span>
            <span>Syntax: <strong>${escapeHtml(session.report_syntax)}</strong></span>
            <span>Attachments: <strong>${session.attached_images.length}</strong></span>
          </div>
          ${this.renderFeynmanSection(session)}
          <div class="preview-pane">${renderReportMarkup(session.report_syntax, session.report_text)}</div>
          ${imagesHtml}
        </div>
      </details>
    `;
  }

  private hydrateSessionThumbs(session: SessionRecord, detailsEl: HTMLDetailsElement): void {
    for (const img of session.attached_images) {
      const path = img.stored_path;
      if (this.thumbCache.has(path) || this.thumbInFlight.has(path)) {
        continue;
      }
      this.thumbInFlight.add(path);
      this.callbacks
        .onReadAttachmentDataUrl(path)
        .then((dataUrl) => {
          this.thumbCache.set(path, dataUrl);
          this.updateThumbElement(detailsEl, path, img.filename, dataUrl);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.callbacks.onError(`Could not load archived image "${img.filename}": ${msg}`);
        })
        .finally(() => {
          this.thumbInFlight.delete(path);
        });
    }
  }

  private updateThumbElement(
    detailsEl: HTMLDetailsElement,
    storedPath: string,
    filename: string,
    dataUrl: string,
  ): void {
    const buttons = detailsEl.querySelectorAll<HTMLButtonElement>("button[data-action='archive-open-image']");
    for (const btn of buttons) {
      if (btn.dataset.path === storedPath) {
        btn.disabled = false;
        btn.innerHTML = `<img class="thumb-img" src="${escapeHtml(dataUrl)}" alt="${escapeHtml(filename)}" />`;
      }
    }
  }

  private async handleClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const btn = target.closest<HTMLButtonElement>("button[data-action]");
    if (!btn || btn.disabled) return;

    const action = btn.dataset.action;
    if (action === "refresh-archive") {
      await this.refresh();
      return;
    }

    if (action === "export-json" || action === "export-md") {
      this.isExporting = true;
      this.render();
      try {
        this.lastExport =
          action === "export-json"
            ? await this.callbacks.onExportJson()
            : await this.callbacks.onExportMarkdown();
      } catch {
        /* Error already surfaced via host banner */
      } finally {
        this.isExporting = false;
        this.render();
      }
      return;
    }

    if (action === "archive-copy-draft") {
      const date = btn.dataset.date;
      const session = this.sessions.find((s) => s.date === date);
      const parsed = session ? parseFeynmanFeedback(session.ai_feedback) : null;
      const draft = parsed?.ig_draft_line?.trim() ?? "";
      if (!draft) return;

      const ok = await copyTextToClipboard(draft);
      if (!ok) {
        this.callbacks.onError("Could not copy draft line to clipboard.");
        return;
      }
      const feedbackEl = btn.parentElement?.querySelector<HTMLElement>(
        "[data-role='archive-copy-feedback']",
      );
      if (feedbackEl) {
        feedbackEl.textContent = "Copied";
        feedbackEl.classList.remove("hidden");
        window.setTimeout(() => {
          feedbackEl.textContent = "";
          feedbackEl.classList.add("hidden");
        }, 2000);
      }
      return;
    }

    if (action === "archive-open-image") {
      const path = btn.dataset.path;
      const filename = btn.dataset.filename ?? "Attachment";
      if (path) {
        const dataUrl = this.thumbCache.get(path);
        if (dataUrl) {
          openImageLightbox(dataUrl, filename);
        }
      }
    }
  }
}
