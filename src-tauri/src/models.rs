use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const TERM_START: &str = "2026-12-21";
pub const TERM_END: &str = "2027-03-08";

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
}

impl AiVerdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotRun => "NOT_RUN",
        }
    }

    pub fn from_db(value: &str) -> Result<Self, AppError> {
        match value {
            "NOT_RUN" | "" => Ok(Self::NotRun),
            other => Err(AppError::Validation(format!("unknown ai verdict: {other}"))),
        }
    }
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
pub enum StubStatus {
    NotImplemented,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StubResponse {
    pub phase: u8,
    pub feature: String,
    pub status: StubStatus,
    pub message: String,
}
