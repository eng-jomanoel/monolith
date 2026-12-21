import type {
  AiProviderKind,
  AiVerdict,
  FeynmanGateFeedback,
  FollowUpAnswer,
  SessionMode,
  SessionRecord,
} from "../types/contract";
import { formatTimestamp } from "../utils/date";
import { escapeHtml } from "../utils/html";

export interface FeynmanGatePanelCallbacks {
  onRunGate: (followUpAnswers: FollowUpAnswer[]) => Promise<void>;
  onError: (message: string) => void;
}

const VALID_VERDICTS = new Set<AiVerdict>(["NOT_RUN", "PASS", "RETRY", "UNAVAILABLE"]);
const VALID_PROVIDERS = new Set<AiProviderKind>([
  "ollama",
  "openai_compatible",
  "deterministic_local",
]);

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function asFollowUpArray(value: unknown): FollowUpAnswer[] {
  if (!Array.isArray(value)) return [];
  const results: FollowUpAnswer[] = [];
  for (const item of value) {
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const question = typeof rec.question === "string" ? rec.question : "";
      const answer = typeof rec.answer === "string" ? rec.answer : "";
      if (question || answer) {
        results.push({ question, answer });
      }
    }
  }
  return results;
}

export function parseFeynmanFeedback(raw: string): FeynmanGateFeedback | null {
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith("{")) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    const verdict =
      typeof obj.verdict === "string" && VALID_VERDICTS.has(obj.verdict as AiVerdict)
        ? (obj.verdict as AiVerdict)
        : "NOT_RUN";
    const providerKind =
      typeof obj.provider_kind === "string" &&
      VALID_PROVIDERS.has(obj.provider_kind as AiProviderKind)
        ? (obj.provider_kind as AiProviderKind)
        : "ollama";

    return {
      verdict,
      summary: typeof obj.summary === "string" ? obj.summary : "",
      missing_points: asStringArray(obj.missing_points),
      follow_up_questions: asStringArray(obj.follow_up_questions),
      syntax_notes: asStringArray(obj.syntax_notes),
      ig_draft_line: typeof obj.ig_draft_line === "string" ? obj.ig_draft_line : null,
      provider_kind: providerKind,
      model: typeof obj.model === "string" ? obj.model : "",
      fallback_used: Boolean(obj.fallback_used),
      fallback_reason: typeof obj.fallback_reason === "string" ? obj.fallback_reason : null,
      attempt_number:
        typeof obj.attempt_number === "number" && Number.isFinite(obj.attempt_number)
          ? obj.attempt_number
          : 0,
      follow_up_qa: asFollowUpArray(obj.follow_up_qa),
      evaluated_at: typeof obj.evaluated_at === "string" ? obj.evaluated_at : "",
      override_reason: typeof obj.override_reason === "string" ? obj.override_reason : null,
    };
  } catch {
    return null;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* Fall through to execCommand fallback */
  }
  try {
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.setAttribute("readonly", "");
    temp.style.position = "fixed";
    temp.style.opacity = "0";
    document.body.appendChild(temp);
    temp.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(temp);
    return ok;
  } catch {
    return false;
  }
}

export function getModeRuleDescription(mode: SessionMode): string {
  if (mode === "FULL") {
    return "FULL bar: sign conventions, boundary conditions, units, and assumptions.";
  }
  return `${mode} bar (lower): 2-sentence check or 1 worked example/image.`;
}

export function renderVerdictPill(verdict: AiVerdict): string {
  const safe = VALID_VERDICTS.has(verdict) ? verdict : "NOT_RUN";
  const cls = `verdict-${safe.toLowerCase()}`;
  return `<span class="verdict-pill ${cls}">${escapeHtml(safe)}</span>`;
}

export class FeynmanGatePanelComponent {
  private readonly el: HTMLElement;
  private readonly callbacks: FeynmanGatePanelCallbacks;

  private session: SessionRecord | null = null;
  private feedback: FeynmanGateFeedback | null = null;
  private lastDate = "";
  private lastFeedbackRaw = "";
  private lastVerdict: AiVerdict = "NOT_RUN";
  private lastMode: SessionMode = "FULL";
  private lastImageCount = 0;
  private lastLocked = false;
  private isRunning = false;
  private followUpDrafts: string[] = [];
  private copyFeedbackTimer: number | null = null;

  constructor(callbacks: FeynmanGatePanelCallbacks) {
    this.callbacks = callbacks;
    this.el = document.createElement("div");
    this.el.className = "feynman-panel";
    this.el.setAttribute("aria-label", "AI Feynman Gate");
    this.bindEvents();
  }

  getElement(): HTMLElement {
    return this.el;
  }

  sync(session: SessionRecord): void {
    const locked = session.status === "DONE" || session.status === "SKIPPED";
    const switchedDate = this.lastDate !== session.date;
    const feedbackChanged = this.lastFeedbackRaw !== session.ai_feedback;
    const verdictChanged = this.lastVerdict !== session.ai_verdict;
    const modeChanged = this.lastMode !== session.mode;
    const imageCountChanged = this.lastImageCount !== session.attached_images.length;
    const lockedChanged = this.lastLocked !== locked;

    this.session = session;
    this.lastDate = session.date;
    this.lastFeedbackRaw = session.ai_feedback;
    this.lastVerdict = session.ai_verdict;
    this.lastMode = session.mode;
    this.lastImageCount = session.attached_images.length;
    this.lastLocked = locked;

    if (switchedDate || feedbackChanged) {
      this.feedback = parseFeynmanFeedback(session.ai_feedback);
      const questions = this.feedback?.follow_up_questions ?? [];
      this.followUpDrafts = questions.map((question, idx) => {
        const previous = this.feedback?.follow_up_qa.find((item) => item.question === question);
        return previous ? previous.answer : (this.feedback?.follow_up_qa[idx]?.answer ?? "");
      });
    }

    if (
      switchedDate ||
      feedbackChanged ||
      verdictChanged ||
      modeChanged ||
      imageCountChanged ||
      lockedChanged ||
      this.el.innerHTML === ""
    ) {
      this.render();
    }
  }

  dispose(): void {
    if (this.copyFeedbackTimer !== null) {
      window.clearTimeout(this.copyFeedbackTimer);
      this.copyFeedbackTimer = null;
    }
  }

  private bindEvents(): void {
    this.el.addEventListener("input", (event) => {
      const target = event.target;
      if (target instanceof HTMLTextAreaElement && target.dataset.role === "followup-answer") {
        const idx = Number(target.dataset.index);
        if (Number.isInteger(idx) && idx >= 0) {
          this.followUpDrafts[idx] = target.value;
        }
      }
    });

    this.el.addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const btn = target.closest<HTMLButtonElement>("button[data-action]");
      if (!btn || btn.disabled) return;

      const action = btn.dataset.action;
      if (action === "run-feynman-gate") {
        void this.handleRunGate([]);
      } else if (action === "submit-followups") {
        const answers = this.collectFollowUpAnswers();
        void this.handleRunGate(answers);
      } else if (action === "copy-ig-draft") {
        void this.handleCopyDraft(btn);
      }
    });
  }

  private collectFollowUpAnswers(): FollowUpAnswer[] {
    const questions = this.feedback?.follow_up_questions ?? [];
    return questions.map((question, idx) => ({
      question,
      answer: (this.followUpDrafts[idx] ?? "").trim(),
    }));
  }

  private async handleRunGate(followUpAnswers: FollowUpAnswer[]): Promise<void> {
    if (!this.session || this.isRunning || this.lastLocked) return;
    this.isRunning = true;
    this.render();
    try {
      await this.callbacks.onRunGate(followUpAnswers);
    } catch {
      /* Error surfaced via host banner */
    } finally {
      this.isRunning = false;
      this.render();
    }
  }

  private async handleCopyDraft(btn: HTMLButtonElement): Promise<void> {
    const draft = this.feedback?.ig_draft_line?.trim() ?? "";
    if (!draft) return;
    const ok = await copyTextToClipboard(draft);
    const feedbackEl = btn.parentElement?.querySelector<HTMLElement>("[data-role='copy-feedback']");
    if (!ok) {
      this.callbacks.onError("Could not copy draft line to clipboard.");
      return;
    }
    if (feedbackEl) {
      feedbackEl.textContent = "Copied";
      feedbackEl.classList.remove("hidden");
    }
    if (this.copyFeedbackTimer !== null) {
      window.clearTimeout(this.copyFeedbackTimer);
    }
    this.copyFeedbackTimer = window.setTimeout(() => {
      if (feedbackEl) {
        feedbackEl.textContent = "";
        feedbackEl.classList.add("hidden");
      }
      this.copyFeedbackTimer = null;
    }, 2000);
  }

  private render(): void {
    const session = this.session;
    if (!session) {
      this.el.innerHTML = "";
      return;
    }

    const locked = session.status === "DONE" || session.status === "SKIPPED";
    const verdict = session.ai_verdict;
    const fb = this.feedback;
    const imageCount = session.attached_images.length;
    const runLabel = this.isRunning
      ? "Evaluating…"
      : verdict === "NOT_RUN"
        ? "Run Feynman Gate"
        : "Re-evaluate";

    const modeRule = getModeRuleDescription(session.mode);
    const overridePill =
      session.bypass_used === 1 ? `<span class="override-pill">OVERRIDE</span>` : "";

    const metaParts: string[] = [];
    if (fb) {
      if (fb.provider_kind) metaParts.push(`Provider: ${escapeHtml(fb.provider_kind)}`);
      if (fb.model) metaParts.push(`Model: ${escapeHtml(fb.model)}`);
      if (fb.attempt_number > 0) metaParts.push(`Attempt: ${fb.attempt_number}`);
      if (fb.evaluated_at) metaParts.push(`At: ${escapeHtml(formatTimestamp(fb.evaluated_at))}`);
    }
    const metaHtml =
      metaParts.length > 0 ? `<div class="feynman-meta-row">${metaParts.join(" · ")}</div>` : "";

    const syntaxNotesHtml =
      fb && fb.syntax_notes.length > 0
        ? `
          <div class="feynman-callout syntax-notes-box" role="note">
            <div class="feynman-callout-title">Syntax Notes (Non-blocking)</div>
            <div class="syntax-notes-sub">Formatting notes never fail a sound engineering explanation.</div>
            <ul class="feynman-list">
              ${fb.syntax_notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}
            </ul>
          </div>
        `
        : "";

    let conceptHtml = "";
    if (fb) {
      const missingList =
        fb.missing_points.length > 0
          ? `
            <div class="feynman-callout-title">Missing Points</div>
            <ul class="feynman-list">
              ${fb.missing_points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join("")}
            </ul>
          `
          : "";
      if (fb.summary.trim() || missingList) {
        conceptHtml = `
          <div class="feynman-callout concept-eval-box">
            <div class="feynman-callout-title">Concept Evaluation</div>
            ${fb.summary.trim() ? `<p class="feynman-summary">${escapeHtml(fb.summary)}</p>` : ""}
            ${missingList}
          </div>
        `;
      }
    } else if (session.ai_feedback.trim()) {
      conceptHtml = `
        <div class="feynman-callout concept-eval-box">
          <div class="feynman-callout-title">Saved Feedback</div>
          <p class="feynman-summary">${escapeHtml(session.ai_feedback.trim())}</p>
        </div>
      `;
    }

    let retryHtml = "";
    if (verdict === "RETRY" && fb && fb.follow_up_questions.length > 0) {
      retryHtml = `
        <div class="feynman-callout followup-loop">
          <div class="feynman-callout-title">Follow-Up Questions (Session stays IN_PROGRESS)</div>
          ${fb.follow_up_questions
            .map(
              (question, idx) => `
              <div class="followup-item">
                <label class="followup-question" for="followup-q-${idx}">${escapeHtml(question)}</label>
                <textarea
                  id="followup-q-${idx}"
                  class="followup-textarea"
                  data-role="followup-answer"
                  data-index="${idx}"
                  spellcheck="false"
                  placeholder="Write your concise engineering clarification..."
                  ${locked || this.isRunning ? "disabled" : ""}
                >${escapeHtml(this.followUpDrafts[idx] ?? "")}</textarea>
              </div>
            `,
            )
            .join("")}
          <div class="followup-actions">
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-action="submit-followups"
              ${locked || this.isRunning ? "disabled" : ""}
            >${this.isRunning ? "Evaluating…" : "Submit Follow-Up Answers"}</button>
          </div>
        </div>
      `;
    }

    let unavailableHtml = "";
    if (verdict === "UNAVAILABLE") {
      const reason =
        fb?.fallback_reason?.trim() ||
        "Provider was unreachable or timed out. Use the manual checklist below or retry.";
      const checklist =
        fb && fb.follow_up_questions.length > 0
          ? `
            <div class="feynman-callout-title">Manual Self-Check Checklist</div>
            <ul class="feynman-list">
              ${fb.follow_up_questions.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
            </ul>
          `
          : "";
      unavailableHtml = `
        <div class="feynman-callout fallback-box" role="alert">
          <div class="feynman-callout-title">Fallback Mode — Gate Unavailable</div>
          <p class="feynman-summary">${escapeHtml(reason)}</p>
          ${checklist}
          <div class="followup-actions">
            <button
              type="button"
              class="btn btn-sm"
              data-action="run-feynman-gate"
              ${locked || this.isRunning ? "disabled" : ""}
            >Retry Evaluation</button>
          </div>
        </div>
      `;
    }

    const igDraft = verdict === "PASS" ? (fb?.ig_draft_line?.trim() ?? "") : "";
    const copyAllowed = session.status !== "SKIPPED";
    const igDraftHtml = igDraft
      ? `
        <div class="feynman-callout ig-draft-card">
          <div class="ig-draft-header">
            <span class="ig-draft-title">@eng.jomanoel Draft Line (Plain copyable text — never auto-posted)</span>
            <div class="ig-draft-actions">
              <span class="ig-copy-feedback hidden" data-role="copy-feedback" role="status"></span>
              <button
                type="button"
                class="btn btn-sm"
                data-action="copy-ig-draft"
                ${copyAllowed ? "" : "disabled"}
              >Copy Draft</button>
            </div>
          </div>
          <pre class="ig-draft-text">${escapeHtml(igDraft)}</pre>
        </div>
      `
      : "";

    const bodyInner =
      syntaxNotesHtml || conceptHtml || retryHtml || unavailableHtml || igDraftHtml
        ? `${metaHtml}${syntaxNotesHtml}${conceptHtml}${retryHtml}${unavailableHtml}${igDraftHtml}`
        : `<p class="feynman-empty">Not evaluated yet. Run the Feynman Gate to check conceptual soundness before marking DONE.</p>`;

    this.el.innerHTML = `
      <div class="feynman-header">
        <div class="feynman-header-left">
          <h3 class="feynman-title">AI Feynman Gate</h3>
          ${renderVerdictPill(verdict)}
          ${overridePill}
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          data-action="run-feynman-gate"
          ${locked || this.isRunning ? "disabled" : ""}
        >${escapeHtml(runLabel)}</button>
      </div>
      <div class="feynman-mode-bar">
        <span><strong>Mode Bar:</strong> ${escapeHtml(modeRule)}</span>
        <span><strong>Multimodal images:</strong> ${imageCount}</span>
      </div>
      <div class="feynman-body">
        ${bodyInner}
      </div>
    `;
  }
}
