import { renderLatexPreview } from "../preview/latexPreview";
import { renderTypstPreviewPlaceholder } from "../preview/typstPreview";
import type {
  AttachedImage,
  MarkDonePayload,
  RemoveImagePayload,
  ReportSyntax,
  SaveDraftPayload,
  SaveImagePayload,
  SessionRecord,
} from "../types/contract";
import { escapeHtml, formatFileSize } from "../utils/html";
import { openImageLightbox } from "./lightbox";

export interface ReportPanelCallbacks {
  getElapsedMinutes: () => number;
  onSaveDraft: (payload: SaveDraftPayload) => Promise<void>;
  onMarkDone: (payload: MarkDonePayload) => Promise<void>;
  onSaveImage: (payload: SaveImagePayload) => Promise<void>;
  onRemoveImage: (payload: RemoveImagePayload) => Promise<void>;
  onReadAttachmentDataUrl: (storedPath: string) => Promise<string>;
  onError: (message: string) => void;
}

const ACCEPTED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const EXTENSION_MIME_MAP: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const DRAFT_DEBOUNCE_MS = 600;

export function renderReportMarkup(syntax: ReportSyntax, source: string): string {
  if (syntax === "latex") {
    return renderLatexPreview(source);
  }
  if (syntax === "typst") {
    return renderTypstPreviewPlaceholder(source);
  }
  if (!source.trim()) {
    return `<p class="preview-empty">No report content yet.</p>`;
  }
  return `<pre class="preview-plain">${escapeHtml(source)}</pre>`;
}

function resolveImageMime(file: File): string | null {
  if (ACCEPTED_MIME_TYPES.has(file.type)) {
    return file.type;
  }
  const dot = file.name.lastIndexOf(".");
  if (dot !== -1) {
    const ext = file.name.slice(dot + 1).toLowerCase();
    return EXTENSION_MIME_MAP[ext] ?? null;
  }
  return null;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read file "${file.name}".`));
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(`Unexpected read result for "${file.name}".`));
        return;
      }
      const comma = reader.result.indexOf(",");
      resolve(comma >= 0 ? reader.result.slice(comma + 1) : reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export class ReportPanelComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: ReportPanelCallbacks;

  private session: SessionRecord | null = null;
  private currentDate = "";
  private syntax: ReportSyntax = "typst";
  private reportText = "";
  private pointer = "";
  private pointerError = "";
  private saveState: "idle" | "dirty" | "saving" | "saved" | "error" = "idle";
  private isSubmitting = false;
  private draftTimerId: number | null = null;
  private mountedDomBuilt = false;

  private readonly thumbCache = new Map<string, string>();
  private readonly thumbInFlight = new Set<string>();

  private lockedNoticeEl!: HTMLElement;
  private syntaxButtons: HTMLButtonElement[] = [];
  private saveStatusEl!: HTMLElement;
  private textareaEl!: HTMLTextAreaElement;
  private previewEl!: HTMLElement;
  private dropzoneEl!: HTMLElement;
  private fileInputEl!: HTMLInputElement;
  private thumbGridEl!: HTMLElement;
  private pointerInputEl!: HTMLInputElement;
  private pointerErrorEl!: HTMLElement;
  private markDoneBtnEl!: HTMLButtonElement;

  constructor(callbacks: ReportPanelCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("section");
    this.el.className = "panel report-panel";
    this.el.setAttribute("aria-label", "Session report and completion");
    this.buildDom();
  }

  getElement(): HTMLElement {
    return this.el;
  }

  cancelPendingDraft(): void {
    if (this.draftTimerId !== null) {
      window.clearTimeout(this.draftTimerId);
      this.draftTimerId = null;
    }
  }

  sync(session: SessionRecord, forceReplaceFields = false): void {
    const switchedDate = this.currentDate !== session.date;
    this.session = session;
    this.currentDate = session.date;

    const isTerminal = session.status === "DONE" || session.status === "SKIPPED";
    if (switchedDate || forceReplaceFields || isTerminal) {
      this.cancelPendingDraft();
      this.syntax = session.report_syntax || "typst";
      this.reportText = session.report_text;
      this.pointer = session.next_problem_pointer;
      this.pointerError = "";
      this.saveState = isTerminal ? "idle" : "saved";

      if (this.mountedDomBuilt) {
        this.textareaEl.value = this.reportText;
        this.pointerInputEl.value = this.pointer;
      }
    }

    this.applyStateToDom();
    this.hydrateThumbnails(session.attached_images);
  }

  dispose(): void {
    this.cancelPendingDraft();
  }

  private buildDom(): void {
    this.el.innerHTML = `
      <div class="panel-header">
        <h2 class="panel-title">Report</h2>
        <span class="save-status" data-role="save-status"></span>
      </div>
      <div class="locked-notice hidden" data-role="locked-notice"></div>
      <div class="report-toolbar">
        <div class="syntax-toggle" role="group" aria-label="Report syntax">
          <button type="button" class="syntax-btn" data-syntax="typst">typst</button>
          <button type="button" class="syntax-btn" data-syntax="latex">latex</button>
          <button type="button" class="syntax-btn" data-syntax="plain">plain</button>
        </div>
        <span class="dropzone-hint">Auto-saved locally</span>
      </div>
      <div class="editor-split">
        <div class="editor-pane">
          <div class="pane-label">Source</div>
          <textarea
            class="report-textarea"
            data-role="report-textarea"
            spellcheck="false"
            placeholder="Write session notes, derivations, or problem checkpoints..."
          ></textarea>
        </div>
        <div class="editor-pane">
          <div class="pane-label">Preview</div>
          <div class="preview-pane" data-role="preview-pane"></div>
        </div>
      </div>
      <div class="attachments-section">
        <div class="dropzone" data-role="dropzone">
          <div>
            <strong>Attachments</strong>
            <span class="dropzone-hint"> · Drop PNG, JPEG, WEBP, or GIF here</span>
          </div>
          <div>
            <input
              type="file"
              class="file-input-hidden"
              data-role="file-input"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
            />
            <button type="button" class="btn btn-sm" data-action="pick-image">Add Image</button>
          </div>
        </div>
        <div class="thumb-grid" data-role="thumb-grid"></div>
      </div>
      <div class="complete-section">
        <div class="complete-row">
          <div class="field-group">
            <label class="field-label" for="next-problem-pointer">
              Next Problem Pointer<span class="required-mark">*</span>
            </label>
            <input
              id="next-problem-pointer"
              type="text"
              class="text-input"
              data-role="pointer-input"
              placeholder="e.g. Beer & Johnston Ch. 4 Problem 4.37"
              autocomplete="off"
            />
          </div>
          <button type="button" class="btn btn-done" data-action="mark-done">Mark DONE</button>
        </div>
        <div class="field-error hidden" data-role="pointer-error" role="alert"></div>
      </div>
    `;

    this.lockedNoticeEl = this.el.querySelector<HTMLElement>("[data-role='locked-notice']")!;
    this.syntaxButtons = Array.from(this.el.querySelectorAll<HTMLButtonElement>("button[data-syntax]"));
    this.saveStatusEl = this.el.querySelector<HTMLElement>("[data-role='save-status']")!;
    this.textareaEl = this.el.querySelector<HTMLTextAreaElement>("[data-role='report-textarea']")!;
    this.previewEl = this.el.querySelector<HTMLElement>("[data-role='preview-pane']")!;
    this.dropzoneEl = this.el.querySelector<HTMLElement>("[data-role='dropzone']")!;
    this.fileInputEl = this.el.querySelector<HTMLInputElement>("[data-role='file-input']")!;
    this.thumbGridEl = this.el.querySelector<HTMLElement>("[data-role='thumb-grid']")!;
    this.pointerInputEl = this.el.querySelector<HTMLInputElement>("[data-role='pointer-input']")!;
    this.pointerErrorEl = this.el.querySelector<HTMLElement>("[data-role='pointer-error']")!;
    this.markDoneBtnEl = this.el.querySelector<HTMLButtonElement>("button[data-action='mark-done']")!;

    this.mountedDomBuilt = true;
    this.bindEvents();
  }

  private bindEvents(): void {
    this.syntaxButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        if (this.isLocked()) return;
        const nextSyntax = btn.dataset.syntax;
        if (nextSyntax === "typst" || nextSyntax === "latex" || nextSyntax === "plain") {
          this.syntax = nextSyntax;
          this.renderPreview();
          this.applySyntaxButtons();
          this.scheduleDraftSave();
        }
      });
    });

    this.textareaEl.addEventListener("input", () => {
      if (this.isLocked()) return;
      this.reportText = this.textareaEl.value;
      this.renderPreview();
      this.scheduleDraftSave();
    });

    this.pointerInputEl.addEventListener("input", () => {
      if (this.isLocked()) return;
      this.pointer = this.pointerInputEl.value;
      if (this.pointer.trim() && this.pointerError) {
        this.pointerError = "";
        this.renderPointerError();
      }
      this.scheduleDraftSave();
    });

    const pickBtn = this.el.querySelector<HTMLButtonElement>("button[data-action='pick-image']")!;
    pickBtn.addEventListener("click", () => {
      if (!this.isLocked()) {
        this.fileInputEl.click();
      }
    });

    this.fileInputEl.addEventListener("change", () => {
      const files = Array.from(this.fileInputEl.files ?? []);
      this.fileInputEl.value = "";
      if (files.length > 0) {
        void this.uploadFiles(files);
      }
    });

    this.dropzoneEl.addEventListener("dragover", (event) => {
      if (this.isLocked()) return;
      event.preventDefault();
      this.dropzoneEl.classList.add("drag-active");
    });

    this.dropzoneEl.addEventListener("dragleave", () => {
      this.dropzoneEl.classList.remove("drag-active");
    });

    this.dropzoneEl.addEventListener("drop", (event) => {
      this.dropzoneEl.classList.remove("drag-active");
      if (this.isLocked()) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) {
        void this.uploadFiles(files);
      }
    });

    this.thumbGridEl.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;

      const removeBtn = target.closest<HTMLButtonElement>("button[data-action='remove-image']");
      if (removeBtn && !removeBtn.disabled && this.session) {
        const storedPath = removeBtn.dataset.path;
        if (storedPath) {
          this.thumbCache.delete(storedPath);
          void this.callbacks.onRemoveImage({
            date: this.session.date,
            stored_path: storedPath,
          });
        }
        return;
      }

      const previewBtn = target.closest<HTMLButtonElement>("button[data-action='open-image']");
      if (previewBtn) {
        const storedPath = previewBtn.dataset.path;
        const filename = previewBtn.dataset.filename ?? "Attachment";
        if (storedPath) {
          const dataUrl = this.thumbCache.get(storedPath);
          if (dataUrl) {
            openImageLightbox(dataUrl, filename);
          }
        }
      }
    });

    this.markDoneBtnEl.addEventListener("click", () => {
      void this.handleMarkDone();
    });
  }

  private isLocked(): boolean {
    if (!this.session) return true;
    return this.session.status === "DONE" || this.session.status === "SKIPPED";
  }

  private applyStateToDom(): void {
    const locked = this.isLocked();
    const status = this.session?.status;

    if (locked && status) {
      this.lockedNoticeEl.classList.remove("hidden", "done", "skipped");
      if (status === "DONE") {
        this.lockedNoticeEl.classList.add("done");
        this.lockedNoticeEl.textContent = "Session completed (DONE) — Today controls are locked read-only.";
      } else {
        this.lockedNoticeEl.classList.add("skipped");
        this.lockedNoticeEl.textContent = "Session archived (SKIPPED) — Today controls are locked read-only.";
      }
    } else {
      this.lockedNoticeEl.classList.add("hidden");
    }

    this.applySyntaxButtons();
    this.textareaEl.disabled = locked;
    this.pointerInputEl.disabled = locked || this.isSubmitting;
    this.fileInputEl.disabled = locked;
    this.markDoneBtnEl.disabled = locked || this.isSubmitting;

    const pickBtn = this.el.querySelector<HTMLButtonElement>("button[data-action='pick-image']");
    if (pickBtn) pickBtn.disabled = locked;

    this.renderSaveStatus();
    this.renderPreview();
    this.renderPointerError();
    this.renderThumbnails(this.session?.attached_images ?? []);
  }

  private applySyntaxButtons(): void {
    const locked = this.isLocked();
    this.syntaxButtons.forEach((btn) => {
      const isActive = btn.dataset.syntax === this.syntax;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-pressed", String(isActive));
      btn.disabled = locked;
    });
  }

  private renderSaveStatus(): void {
    this.saveStatusEl.className = "save-status";
    if (this.isLocked()) {
      this.saveStatusEl.textContent = "Read-only";
      return;
    }
    switch (this.saveState) {
      case "dirty":
        this.saveStatusEl.textContent = "Unsaved changes";
        this.saveStatusEl.classList.add("saving");
        break;
      case "saving":
        this.saveStatusEl.textContent = "Saving…";
        this.saveStatusEl.classList.add("saving");
        break;
      case "saved":
        this.saveStatusEl.textContent = "Saved";
        this.saveStatusEl.classList.add("saved");
        break;
      case "error":
        this.saveStatusEl.textContent = "Save failed";
        this.saveStatusEl.classList.add("error");
        break;
      default:
        this.saveStatusEl.textContent = "";
    }
  }

  private renderPreview(): void {
    this.previewEl.innerHTML = renderReportMarkup(this.syntax, this.reportText);
  }

  private renderPointerError(): void {
    if (this.pointerError) {
      this.pointerErrorEl.textContent = this.pointerError;
      this.pointerErrorEl.classList.remove("hidden");
      this.pointerInputEl.classList.add("invalid");
    } else {
      this.pointerErrorEl.textContent = "";
      this.pointerErrorEl.classList.add("hidden");
      this.pointerInputEl.classList.remove("invalid");
    }
  }

  private renderThumbnails(images: AttachedImage[]): void {
    if (images.length === 0) {
      this.thumbGridEl.innerHTML = "";
      return;
    }

    const locked = this.isLocked();
    this.thumbGridEl.innerHTML = images
      .map((img) => {
        const cached = this.thumbCache.get(img.stored_path);
        const previewInner = cached
          ? `<img class="thumb-img" src="${escapeHtml(cached)}" alt="${escapeHtml(img.filename)}" />`
          : `<span class="thumb-loading">Loading…</span>`;

        return `
          <div class="thumb-card">
            <button
              type="button"
              class="thumb-preview-btn"
              data-action="open-image"
              data-path="${escapeHtml(img.stored_path)}"
              data-filename="${escapeHtml(img.filename)}"
              ${cached ? "" : "disabled"}
            >${previewInner}</button>
            <div class="thumb-footer">
              <div class="thumb-info">
                <span class="thumb-name" title="${escapeHtml(img.filename)}">${escapeHtml(img.filename)}</span>
                <span class="thumb-size">${escapeHtml(formatFileSize(img.size_bytes))}</span>
              </div>
              <button
                type="button"
                class="btn btn-danger btn-sm"
                data-action="remove-image"
                data-path="${escapeHtml(img.stored_path)}"
                ${locked ? "disabled" : ""}
              >Remove</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  private hydrateThumbnails(images: AttachedImage[]): void {
    for (const img of images) {
      const path = img.stored_path;
      if (this.thumbCache.has(path) || this.thumbInFlight.has(path)) {
        continue;
      }
      this.thumbInFlight.add(path);
      this.callbacks
        .onReadAttachmentDataUrl(path)
        .then((dataUrl) => {
          this.thumbCache.set(path, dataUrl);
          this.renderThumbnails(this.session?.attached_images ?? []);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.callbacks.onError(`Could not load attachment "${img.filename}": ${msg}`);
        })
        .finally(() => {
          this.thumbInFlight.delete(path);
        });
    }
  }

  private scheduleDraftSave(): void {
    if (!this.session || this.isLocked()) return;
    this.saveState = "dirty";
    this.renderSaveStatus();
    this.cancelPendingDraft();
    this.draftTimerId = window.setTimeout(() => {
      this.draftTimerId = null;
      void this.flushDraftSave();
    }, DRAFT_DEBOUNCE_MS);
  }

  private async flushDraftSave(): Promise<void> {
    if (!this.session || this.isLocked()) return;
    this.saveState = "saving";
    this.renderSaveStatus();
    try {
      await this.callbacks.onSaveDraft({
        date: this.session.date,
        report_syntax: this.syntax,
        report_text: this.reportText,
        next_problem_pointer: this.pointer,
      });
      this.saveState = "saved";
    } catch {
      this.saveState = "error";
    }
    this.renderSaveStatus();
  }

  private async uploadFiles(files: File[]): Promise<void> {
    if (!this.session || this.isLocked()) return;

    for (const file of files) {
      const mimeType = resolveImageMime(file);
      if (!mimeType) {
        this.callbacks.onError(
          `Unsupported file type for "${file.name}". Allowed: PNG, JPEG, WEBP, GIF.`,
        );
        continue;
      }
      try {
        const base64 = await readFileAsBase64(file);
        await this.callbacks.onSaveImage({
          date: this.session.date,
          filename: file.name,
          mime_type: mimeType,
          data_base64: base64,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.callbacks.onError(`Image upload failed for "${file.name}": ${msg}`);
      }
    }
  }

  private async handleMarkDone(): Promise<void> {
    if (!this.session || this.isLocked() || this.isSubmitting) return;

    const trimmedPointer = this.pointer.trim();
    if (!trimmedPointer) {
      this.pointerError = "A non-empty next problem pointer is required before marking DONE.";
      this.renderPointerError();
      this.callbacks.onError(this.pointerError);
      this.pointerInputEl.focus();
      return;
    }

    this.pointerError = "";
    this.renderPointerError();
    this.cancelPendingDraft();
    this.isSubmitting = true;
    this.applyStateToDom();

    try {
      await this.callbacks.onMarkDone({
        date: this.session.date,
        actual_minutes: this.callbacks.getElapsedMinutes(),
        report_syntax: this.syntax,
        report_text: this.reportText,
        next_problem_pointer: trimmedPointer,
      });
    } catch {
      /* Error already surfaced via host banner */
    } finally {
      this.isSubmitting = false;
      this.applyStateToDom();
    }
  }
}
