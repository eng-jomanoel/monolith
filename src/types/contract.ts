// Locked Phase 3 contract shared by Rust backend (r3), UI (u3), and verification (q3).
// Do not edit in lane branches. Coordinate changes through docs/PHASE3_CONTRACT.md.

export type SessionStatus = "PENDING" | "IN_PROGRESS" | "DONE" | "SKIPPED";
export type SessionMode = "FULL" | "FLOOR" | "RE_ENTRY";
export type ReportSyntax = "typst" | "latex" | "plain";
export type AiVerdict = "NOT_RUN" | "PASS" | "RETRY" | "UNAVAILABLE";
export type AiProviderKind = "ollama" | "openai_compatible" | "deterministic_local";
export type BlockerPhase =
  | "IDLE"
  | "SOFT_WARNING"
  | "HARD_CUTOFF"
  | "UNLOCKED_DONE"
  | "BYPASSED"
  | "OFF_DAY";

export const TERM_WINDOW = {
  start: "2027-01-04",
  end: "2027-03-08",
} as const;

export const MODE_MINUTES: Record<SessionMode, number> = {
  FULL: 90,
  FLOOR: 15,
  RE_ENTRY: 15,
} as const;

export const EMERGENCY_BYPASS_PHRASE =
  "I confirm emergency blocker bypass for today's study session" as const;

export const A36_REQUIRED_ALLOWLIST = [
  "emergency_calls",
  "phone_sms",
  "alarms",
  "camera_timelapse",
] as const;

export const LAN_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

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
  deadlineBlockerStatus: "deadline_blocker_status",
  deadlineBlockerUpdateConfig: "deadline_blocker_update_config",
  deadlineBlockerBypass: "deadline_blocker_bypass",
  deadlineBlockerAuditLog: "deadline_blocker_audit_log",
  lanSyncStart: "lan_sync_start",
  lanSyncStop: "lan_sync_stop",
  lanSyncStatus: "lan_sync_status",
  lanSyncRotateToken: "lan_sync_rotate_token",
  lanSyncInboxList: "lan_sync_inbox_list",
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

export interface BlockerConfig {
  enabled: boolean;
  dry_run: boolean;
  soft_warning_time: string;
  deadline_time: string;
  blocked_processes: string[];
  allowed_processes: string[];
  hosts_block_enabled: boolean;
  blocked_domains: string[];
}

export interface BlockerConfigInput {
  enabled: boolean;
  dry_run: boolean;
  soft_warning_time: string;
  deadline_time: string;
  blocked_processes: string[];
  allowed_processes: string[];
  hosts_block_enabled: boolean;
  blocked_domains: string[];
}

export interface BlockerArmPayload {
  dry_run?: boolean;
}

export interface BlockerStatus {
  armed: boolean;
  phase: BlockerPhase;
  lock_active: boolean;
  dry_run: boolean;
  date: string;
  soft_warning_time: string;
  deadline_time: string;
  evaluated_at: string;
  deadline_triggered: boolean;
  bypass_used: boolean;
  would_block_processes: string[];
  blocked_actions_taken: string[];
  hosts_elevation_required: boolean;
  hosts_block_active: boolean;
  config: BlockerConfig;
}

export interface BlockerBypassPayload {
  confirmation_phrase: string;
  reason?: string;
}

export interface BlockerBypassAuditEntry {
  id: number;
  date: string;
  confirmation_phrase: string;
  reason: string;
  created_at: string;
}

export interface BlockerBypassResult {
  session: SessionRecord;
  audit_entry: BlockerBypassAuditEntry;
  blocker_status: BlockerStatus;
}

export interface LanSyncStartPayload {
  port?: number;
}

export interface LanInboxItem {
  id: number;
  date: string;
  filename: string;
  stored_path: string;
  mime_type: string;
  size_bytes: number;
  source_device: string;
  received_at: string;
}

export interface LanSyncStatus {
  running: boolean;
  local_ip: string;
  port: number;
  base_url: string;
  pairing_token: string;
  pairing_payload_json: string;
  device_name: string;
  connected: boolean;
  last_heartbeat_at: string;
  last_client_ip: string;
  allowlist: string[];
  inbox_count: number;
}

export interface LanSyncStatePayload {
  date: string;
  course: string;
  mode: SessionMode;
  status: SessionStatus;
  deadline_time: string;
  soft_warning_time: string;
  lock_active: boolean;
  lock_exemption?: "OFF_DAY" | "BYPASSED" | "DISABLED";
  allowlist: string[];
  device_target: string;
  offline_fallback_policy: string;
  synced_at: string;
}

export const DEFAULT_WEEKLY_SCHEDULE: readonly ScheduleEntry[] = [
  { weekday: 1, course_code: "CEM/CT024", course_label: "Resistência dos Materiais I" },
  { weekday: 2, course_code: "CEM/CT024", course_label: "Resistência dos Materiais I - reforço e exercícios" },
  { weekday: 3, course_code: "CEM/CT031", course_label: "Mecânica dos Fluidos I" },
  { weekday: 4, course_code: "CEM/CT032", course_label: "Conformação Mecânica" },
  { weekday: 5, course_code: "MOCK", course_label: "Simulados rotativos e análise de erros" },
  { weekday: 6, course_code: "BUFFER", course_label: "Recuperação opcional" },
  { weekday: 7, course_code: "RESET", course_label: "Planejamento breve e descanso" },
] as const;
