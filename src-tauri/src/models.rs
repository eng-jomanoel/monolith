use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const TERM_START: &str = "2026-12-21";
pub const TERM_END: &str = "2027-03-08";
pub const EMERGENCY_BYPASS_PHRASE: &str =
    "I confirm emergency blocker bypass for today's study session";
pub const A36_REQUIRED_ALLOWLIST: [&str; 4] = [
    "emergency_calls",
    "phone_sms",
    "alarms",
    "camera_timelapse",
];
pub const LAN_ATTACHMENT_MAX_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("database error: {0}")]
    Database(#[from] sqlx::Error),

    #[error("io error: {0}")]
    Io(#[from] std::io::Error),

    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("base64 decode error: {0}")]
    Base64(#[from] base64::DecodeError),

    #[error("validation error: {0}")]
    Validation(String),

    #[error("not found: {0}")]
    NotFound(String),

    #[error("immutable session: {0}")]
    ImmutableSession(String),

    #[error("invalid path: {0}")]
    InvalidPath(String),
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SessionStatus {
    Pending,
    InProgress,
    Done,
    Skipped,
}

impl SessionStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "PENDING",
            Self::InProgress => "IN_PROGRESS",
            Self::Done => "DONE",
            Self::Skipped => "SKIPPED",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, AppError> {
        match value {
            "PENDING" => Ok(Self::Pending),
            "IN_PROGRESS" => Ok(Self::InProgress),
            "DONE" => Ok(Self::Done),
            "SKIPPED" => Ok(Self::Skipped),
            other => Err(AppError::Validation(format!(
                "unknown session status: {other}"
            ))),
        }
    }

    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Skipped)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SessionMode {
    Full,
    Floor,
    ReEntry,
}

impl SessionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Full => "FULL",
            Self::Floor => "FLOOR",
            Self::ReEntry => "RE_ENTRY",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, AppError> {
        match value {
            "FULL" => Ok(Self::Full),
            "FLOOR" => Ok(Self::Floor),
            "RE_ENTRY" => Ok(Self::ReEntry),
            other => Err(AppError::Validation(format!(
                "unknown session mode: {other}"
            ))),
        }
    }

    pub fn target_minutes(self) -> i64 {
        match self {
            Self::Full => 90,
            Self::Floor => 15,
            Self::ReEntry => 15,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ReportSyntax {
    #[default]
    Typst,
    Latex,
    Plain,
}

impl ReportSyntax {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Typst => "typst",
            Self::Latex => "latex",
            Self::Plain => "plain",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, AppError> {
        match value {
            "typst" => Ok(Self::Typst),
            "latex" => Ok(Self::Latex),
            "plain" => Ok(Self::Plain),
            other => Err(AppError::Validation(format!(
                "unknown report syntax: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AiVerdict {
    #[default]
    NotRun,
    Pass,
    Retry,
    Unavailable,
}

impl AiVerdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotRun => "NOT_RUN",
            Self::Pass => "PASS",
            Self::Retry => "RETRY",
            Self::Unavailable => "UNAVAILABLE",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, AppError> {
        match value {
            "NOT_RUN" | "" => Ok(Self::NotRun),
            "PASS" => Ok(Self::Pass),
            "RETRY" => Ok(Self::Retry),
            "UNAVAILABLE" => Ok(Self::Unavailable),
            other => Err(AppError::Validation(format!("unknown ai verdict: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AiProviderKind {
    #[default]
    Ollama,
    OpenaiCompatible,
    DeterministicLocal,
}

impl AiProviderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ollama => "ollama",
            Self::OpenaiCompatible => "openai_compatible",
            Self::DeterministicLocal => "deterministic_local",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, AppError> {
        match value.trim() {
            "ollama" => Ok(Self::Ollama),
            "openai_compatible" => Ok(Self::OpenaiCompatible),
            "deterministic_local" => Ok(Self::DeterministicLocal),
            other => Err(AppError::Validation(format!(
                "unknown ai provider kind: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiProviderConfig {
    pub provider_kind: AiProviderKind,
    pub endpoint_url: String,
    pub model: String,
    pub timeout_ms: i64,
    pub api_key: String,
    pub enabled: bool,
}

impl AiProviderConfig {
    pub fn to_view(&self) -> AiProviderConfigView {
        AiProviderConfigView {
            provider_kind: self.provider_kind,
            endpoint_url: self.endpoint_url.clone(),
            model: self.model.clone(),
            timeout_ms: self.timeout_ms,
            has_api_key: !self.api_key.trim().is_empty(),
            api_key_preview: mask_api_key(&self.api_key),
            enabled: self.enabled,
        }
    }
}

pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        "••••••••".to_string()
    } else {
        let tail: String = chars[chars.len() - 4..].iter().collect();
        format!("••••{tail}")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiProviderConfigView {
    pub provider_kind: AiProviderKind,
    pub endpoint_url: String,
    pub model: String,
    pub timeout_ms: i64,
    pub has_api_key: bool,
    pub api_key_preview: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiProviderConfigInput {
    pub provider_kind: AiProviderKind,
    pub endpoint_url: String,
    pub model: String,
    pub timeout_ms: i64,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FollowUpAnswer {
    pub question: String,
    pub answer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FeynmanGateRunPayload {
    pub date: String,
    pub report_syntax: ReportSyntax,
    pub report_text: String,
    #[serde(default)]
    pub follow_up_answers: Vec<FollowUpAnswer>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FeynmanGateRubric {
    pub verdict: AiVerdict,
    pub summary: String,
    #[serde(default)]
    pub missing_points: Vec<String>,
    #[serde(default)]
    pub follow_up_questions: Vec<String>,
    #[serde(default)]
    pub syntax_notes: Vec<String>,
    #[serde(default)]
    pub ig_draft_line: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FeynmanGateFeedback {
    pub verdict: AiVerdict,
    pub summary: String,
    #[serde(default)]
    pub missing_points: Vec<String>,
    #[serde(default)]
    pub follow_up_questions: Vec<String>,
    #[serde(default)]
    pub syntax_notes: Vec<String>,
    #[serde(default)]
    pub ig_draft_line: Option<String>,
    pub provider_kind: AiProviderKind,
    pub model: String,
    pub fallback_used: bool,
    #[serde(default)]
    pub fallback_reason: Option<String>,
    pub attempt_number: u32,
    #[serde(default)]
    pub follow_up_qa: Vec<FollowUpAnswer>,
    pub evaluated_at: String,
    #[serde(default)]
    pub override_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FeynmanGateResult {
    pub session: SessionRecord,
    pub feedback: FeynmanGateFeedback,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachedImage {
    pub filename: String,
    pub stored_path: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionRecord {
    pub date: String,
    pub course: String,
    pub mode: SessionMode,
    pub status: SessionStatus,
    pub target_minutes: i64,
    pub actual_minutes: i64,
    pub report_syntax: ReportSyntax,
    pub report_text: String,
    pub attached_images: Vec<AttachedImage>,
    pub next_problem_pointer: String,
    pub ai_verdict: AiVerdict,
    pub ai_feedback: String,
    pub deadline_triggered: i64,
    pub bypass_used: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BookmarkInfo {
    pub date: String,
    pub course: String,
    pub next_problem_pointer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduleEntry {
    pub weekday: i64,
    pub course_code: String,
    pub course_label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TodayContext {
    pub session: SessionRecord,
    pub scheduled_label: String,
    pub weekday: i64,
    pub last_bookmark: Option<BookmarkInfo>,
    pub auto_archived_dates: Vec<String>,
    pub re_entry_auto_selected: bool,
    pub is_buffer_off: bool,
    pub buffer_source_weekday: Option<i64>,
    pub term_start: String,
    pub term_end: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SaveDraftPayload {
    pub date: String,
    pub report_syntax: ReportSyntax,
    pub report_text: String,
    pub next_problem_pointer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MarkDonePayload {
    pub date: String,
    pub actual_minutes: i64,
    pub report_syntax: ReportSyntax,
    pub report_text: String,
    pub next_problem_pointer: String,
    #[serde(default)]
    pub manual_gate_override: bool,
    #[serde(default)]
    pub override_reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SaveImagePayload {
    pub date: String,
    pub filename: String,
    pub mime_type: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoveImagePayload {
    pub date: String,
    pub stored_path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Json,
    Markdown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExportResult {
    pub file_path: String,
    pub format: ExportFormat,
    pub session_count: usize,
    pub exported_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BlockerPhase {
    Idle,
    SoftWarning,
    HardCutoff,
    UnlockedDone,
    Bypassed,
    OffDay,
}

impl BlockerPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "IDLE",
            Self::SoftWarning => "SOFT_WARNING",
            Self::HardCutoff => "HARD_CUTOFF",
            Self::UnlockedDone => "UNLOCKED_DONE",
            Self::Bypassed => "BYPASSED",
            Self::OffDay => "OFF_DAY",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockerConfig {
    pub enabled: bool,
    pub dry_run: bool,
    pub soft_warning_time: String,
    pub deadline_time: String,
    pub blocked_processes: Vec<String>,
    pub allowed_processes: Vec<String>,
    pub hosts_block_enabled: bool,
    pub blocked_domains: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockerConfigInput {
    pub enabled: bool,
    pub dry_run: bool,
    pub soft_warning_time: String,
    pub deadline_time: String,
    pub blocked_processes: Vec<String>,
    pub allowed_processes: Vec<String>,
    pub hosts_block_enabled: bool,
    pub blocked_domains: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct BlockerArmPayload {
    #[serde(default)]
    pub dry_run: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockerStatus {
    pub armed: bool,
    pub phase: BlockerPhase,
    pub lock_active: bool,
    pub dry_run: bool,
    pub date: String,
    pub soft_warning_time: String,
    pub deadline_time: String,
    pub evaluated_at: String,
    pub deadline_triggered: bool,
    pub bypass_used: bool,
    pub would_block_processes: Vec<String>,
    pub blocked_actions_taken: Vec<String>,
    pub hosts_elevation_required: bool,
    pub hosts_block_active: bool,
    pub config: BlockerConfig,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockerBypassPayload {
    pub confirmation_phrase: String,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockerBypassAuditEntry {
    pub id: i64,
    pub date: String,
    pub confirmation_phrase: String,
    pub reason: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlockerBypassResult {
    pub session: SessionRecord,
    pub audit_entry: BlockerBypassAuditEntry,
    pub blocker_status: BlockerStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanSyncConfig {
    pub enabled: bool,
    pub bind_port: u16,
    pub pairing_token: String,
    pub device_name: String,
    pub last_heartbeat_at: String,
    pub last_client_ip: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct LanSyncStartPayload {
    #[serde(default)]
    pub port: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanInboxItem {
    pub id: i64,
    pub date: String,
    pub filename: String,
    pub stored_path: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub source_device: String,
    pub received_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanSyncStatus {
    pub running: bool,
    pub local_ip: String,
    pub port: u16,
    pub base_url: String,
    pub pairing_token: String,
    pub pairing_payload_json: String,
    pub device_name: String,
    pub connected: bool,
    pub last_heartbeat_at: String,
    pub last_client_ip: String,
    pub allowlist: Vec<String>,
    pub inbox_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LanSyncStatePayload {
    pub date: String,
    pub course: String,
    pub mode: SessionMode,
    pub status: SessionStatus,
    pub deadline_time: String,
    pub soft_warning_time: String,
    pub lock_active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lock_exemption: Option<String>,
    pub allowlist: Vec<String>,
    pub device_target: String,
    pub offline_fallback_policy: String,
    pub synced_at: String,
}
