// Locked Phase 2 contract shared by Rust backend (r2), UI (u2), and verification (q2).
// Do not edit in lane branches. Coordinate changes through docs/PHASE2_CONTRACT.md.

export type SessionStatus = "PENDING" | "IN_PROGRESS" | "DONE" | "SKIPPED";
export type SessionMode = "FULL" | "FLOOR" | "RE_ENTRY";
export type ReportSyntax = "typst" | "latex" | "plain";
export type AiVerdict = "NOT_RUN" | "PASS" | "RETRY" | "UNAVAILABLE";
export type AiProviderKind = "ollama" | "openai_compatible" | "deterministic_local";

export const TERM_WINDOW = {
  start: "2026-12-21",
  end: "2027-03-08",
} as const;

export const MODE_MINUTES: Record<SessionMode, number> = {
  FULL: 90,
  FLOOR: 15,
  RE_ENTRY: 15,
} as const;

export const IPC_COMMANDS = {
  getTodayContext: "get_today_context",
  setSessionMode: "set_session_mode",
  startSession: "start_session",
  updateSessionTimer: "update_session_timer",
  saveSessionDraft: "save_session_draft",
  markSessionDone: "mark_session_done",
  saveSessionImage: "save_session_image",
  removeSessionImage: "remove_session_image",
  readAttachmentDataUrl: "read_attachment_data_url",
  getArchiveSessions: "get_archive_sessions",
  getWeeklySchedule: "get_weekly_schedule",
  updateWeeklySchedule: "update_weekly_schedule",
  exportSessionsJson: "export_sessions_json",
  exportSessionsMarkdown: "export_sessions_markdown",
  aiFeynmanGateRun: "ai_feynman_gate_run",
  getAiProviderConfig: "get_ai_provider_config",
  updateAiProviderConfig: "update_ai_provider_config",
  deadlineBlockerArm: "deadline_blocker_arm",
  lanSyncStart: "lan_sync_start",
} as const;

export type IpcCommandName = (typeof IPC_COMMANDS)[keyof typeof IPC_COMMANDS];

export interface AttachedImage {
  filename: string;
  stored_path: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export interface SessionRecord {
  date: string;
  course: string;
  mode: SessionMode;
  status: SessionStatus;
  target_minutes: number;
  actual_minutes: number;
  report_syntax: ReportSyntax;
  report_text: string;
  attached_images: AttachedImage[];
  next_problem_pointer: string;
  ai_verdict: AiVerdict;
  ai_feedback: string;
  deadline_triggered: number;
  bypass_used: number;
}

export interface BookmarkInfo {
  date: string;
  course: string;
  next_problem_pointer: string;
}

export interface ScheduleEntry {
  weekday: number; // ISO 1 (Mon) .. 7 (Sun)
  course_code: string;
  course_label: string;
}

export interface TodayContext {
  session: SessionRecord;
  scheduled_label: string;
  weekday: number;
  last_bookmark: BookmarkInfo | null;
  auto_archived_dates: string[];
  re_entry_auto_selected: boolean;
  is_buffer_off: boolean;
  buffer_source_weekday: number | null;
  term_start: string;
  term_end: string;
}

export interface SaveDraftPayload {
  date: string;
  report_syntax: ReportSyntax;
  report_text: string;
  next_problem_pointer: string;
}

export interface MarkDonePayload {
  date: string;
  actual_minutes: number;
  report_syntax: ReportSyntax;
  report_text: string;
  next_problem_pointer: string;
  manual_gate_override?: boolean;
  override_reason?: string;
}

export interface SaveImagePayload {
  date: string;
  filename: string;
  mime_type: string;
  data_base64: string;
}

export interface RemoveImagePayload {
  date: string;
  stored_path: string;
}

export interface ExportResult {
  file_path: string;
  format: "json" | "markdown";
  session_count: number;
  exported_at: string;
}

export interface FollowUpAnswer {
  question: string;
  answer: string;
}

export interface FeynmanGateRunPayload {
  date: string;
  report_syntax: ReportSyntax;
  report_text: string;
  follow_up_answers: FollowUpAnswer[];
}

export interface FeynmanGateRubric {
  verdict: "PASS" | "RETRY";
  summary: string;
  missing_points: string[];
  follow_up_questions: string[];
  syntax_notes: string[];
  ig_draft_line: string | null;
}

export interface FeynmanGateFeedback {
  verdict: AiVerdict;
  summary: string;
  missing_points: string[];
  follow_up_questions: string[];
  syntax_notes: string[];
  ig_draft_line: string | null;
  provider_kind: AiProviderKind;
  model: string;
  fallback_used: boolean;
  fallback_reason: string | null;
  attempt_number: number;
  follow_up_qa: FollowUpAnswer[];
  evaluated_at: string;
  override_reason: string | null;
}

export interface FeynmanGateResult {
  session: SessionRecord;
  feedback: FeynmanGateFeedback;
}

export interface AiProviderConfigView {
  provider_kind: AiProviderKind;
  endpoint_url: string;
  model: string;
  timeout_ms: number;
  has_api_key: boolean;
  api_key_preview: string;
  enabled: boolean;
}

export interface AiProviderConfigInput {
  provider_kind: AiProviderKind;
  endpoint_url: string;
  model: string;
  timeout_ms: number;
  api_key?: string | null;
  clear_api_key?: boolean;
  enabled: boolean;
}

export interface StubResponse {
  phase: 2 | 3;
  feature: string;
  status: "NOT_IMPLEMENTED";
  message: string;
}

export const DEFAULT_WEEKLY_SCHEDULE: readonly ScheduleEntry[] = [
  { weekday: 1, course_code: "CEM/CT024", course_label: "Resistência dos Materiais I" },
  { weekday: 2, course_code: "CAD/CAREER", course_label: "SOLIDWORKS / Job Applications" },
  { weekday: 3, course_code: "CEM/CT031", course_label: "Mecânica dos Fluidos I" },
  { weekday: 4, course_code: "CEM/CT032", course_label: "Processos de Conformação Mecânica" },
  { weekday: 5, course_code: "MOCK", course_label: "Rotating Timed Mock Exam" },
  { weekday: 6, course_code: "BUFFER", course_label: "Buffer Day" },
  { weekday: 7, course_code: "RESET", course_label: "Confirm next week's 3 problem pointers" },
] as const;
