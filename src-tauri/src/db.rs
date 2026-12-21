use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};

use crate::models::{
    AiProviderConfig, AiProviderConfigInput, AiProviderKind, AiVerdict, AppError, AttachedImage,
    BookmarkInfo, ReportSyntax, ScheduleEntry, SessionMode, SessionRecord, SessionStatus,
};

pub const MIGRATION_001_SQL: &str = include_str!("../migrations/001_init_sessions.sql");
pub const MIGRATION_002_SQL: &str = include_str!("../migrations/002_settings.sql");
pub const MIGRATION_003_SQL: &str = include_str!("../migrations/003_ai_provider_config.sql");

const MIN_PROVIDER_TIMEOUT_MS: i64 = 250;
const MAX_PROVIDER_TIMEOUT_MS: i64 = 120_000;

pub async fn init_pool(db_path: &Path) -> Result<SqlitePool, AppError> {
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let options = SqliteConnectOptions::new()
        .filename(db_path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .busy_timeout(Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await?;

    sqlx::query("PRAGMA journal_mode = WAL;")
        .execute(&pool)
        .await?;
    sqlx::query("PRAGMA busy_timeout = 5000;")
        .execute(&pool)
        .await?;

    apply_schema(&pool).await?;
    Ok(pool)
}

/// Applies the idempotent DDL from migrations 001, 002, and 003 directly
/// without touching `_sqlx_migrations`, so tauri-plugin-sql's migrator runs cleanly too.
pub async fn apply_schema(pool: &SqlitePool) -> Result<(), AppError> {
    execute_sql_script(pool, MIGRATION_001_SQL).await?;
    execute_sql_script(pool, MIGRATION_002_SQL).await?;
    execute_sql_script(pool, MIGRATION_003_SQL).await?;
    Ok(())
}

async fn execute_sql_script(pool: &SqlitePool, script: &'static str) -> Result<(), AppError> {
    for statement in script.split(';') {
        let trimmed = statement.trim();
        if !trimmed.is_empty() {
            sqlx::query(trimmed).execute(pool).await?;
        }
    }
    Ok(())
}

pub fn row_to_session(row: &sqlx::sqlite::SqliteRow) -> Result<SessionRecord, AppError> {
    let mode_raw: String = row.try_get("mode")?;
    let status_raw: String = row.try_get("status")?;
    let syntax_raw: Option<String> = row.try_get("report_syntax")?;
    let attached_raw: Option<String> = row.try_get("attached_images")?;
    let ai_verdict_raw: Option<String> = row.try_get("ai_verdict")?;

    let attached_images: Vec<AttachedImage> = match attached_raw.as_deref() {
        None | Some("") => Vec::new(),
        Some(json_str) => serde_json::from_str(json_str)?,
    };

    Ok(SessionRecord {
        date: row.try_get("date")?,
        course: row.try_get("course")?,
        mode: SessionMode::from_db(&mode_raw)?,
        status: SessionStatus::from_db(&status_raw)?,
        target_minutes: row.try_get("target_minutes")?,
        actual_minutes: row.try_get::<Option<i64>, _>("actual_minutes")?.unwrap_or(0),
        report_syntax: ReportSyntax::from_db(syntax_raw.as_deref().unwrap_or("typst"))?,
        report_text: row
            .try_get::<Option<String>, _>("report_text")?
            .unwrap_or_default(),
        attached_images,
        next_problem_pointer: row
            .try_get::<Option<String>, _>("next_problem_pointer")?
            .unwrap_or_default(),
        ai_verdict: AiVerdict::from_db(ai_verdict_raw.as_deref().unwrap_or("NOT_RUN"))?,
        ai_feedback: row
            .try_get::<Option<String>, _>("ai_feedback")?
            .unwrap_or_default(),
        deadline_triggered: row
            .try_get::<Option<i64>, _>("deadline_triggered")?
            .unwrap_or(0),
        bypass_used: row.try_get::<Option<i64>, _>("bypass_used")?.unwrap_or(0),
    })
}

pub async fn get_session_by_date(
    pool: &SqlitePool,
    date: &str,
) -> Result<Option<SessionRecord>, AppError> {
    let row = sqlx::query(
        "SELECT date, course, mode, status, target_minutes, actual_minutes, \
         report_syntax, report_text, attached_images, next_problem_pointer, \
         ai_verdict, ai_feedback, deadline_triggered, bypass_used \
         FROM sessions WHERE date = ?1",
    )
    .bind(date)
    .fetch_optional(pool)
    .await?;
    row.as_ref().map(row_to_session).transpose()
}

pub async fn insert_session(pool: &SqlitePool, session: &SessionRecord) -> Result<(), AppError> {
    let attached_json = serde_json::to_string(&session.attached_images)?;
    sqlx::query(
        "INSERT INTO sessions (
            date, course, mode, status, target_minutes, actual_minutes,
            report_syntax, report_text, attached_images, next_problem_pointer,
            ai_verdict, ai_feedback, deadline_triggered, bypass_used
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
    )
    .bind(&session.date)
    .bind(&session.course)
    .bind(session.mode.as_str())
    .bind(session.status.as_str())
    .bind(session.target_minutes)
    .bind(session.actual_minutes)
    .bind(session.report_syntax.as_str())
    .bind(&session.report_text)
    .bind(&attached_json)
    .bind(&session.next_problem_pointer)
    .bind(session.ai_verdict.as_str())
    .bind(&session.ai_feedback)
    .bind(session.deadline_triggered)
    .bind(session.bypass_used)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get_all_sessions_desc(pool: &SqlitePool) -> Result<Vec<SessionRecord>, AppError> {
    let rows = sqlx::query(
        "SELECT date, course, mode, status, target_minutes, actual_minutes, \
         report_syntax, report_text, attached_images, next_problem_pointer, \
         ai_verdict, ai_feedback, deadline_triggered, bypass_used \
         FROM sessions ORDER BY date DESC",
    )
    .fetch_all(pool)
    .await?;
    rows.iter().map(row_to_session).collect()
}

pub async fn get_all_sessions_asc(pool: &SqlitePool) -> Result<Vec<SessionRecord>, AppError> {
    let rows = sqlx::query(
        "SELECT date, course, mode, status, target_minutes, actual_minutes, \
         report_syntax, report_text, attached_images, next_problem_pointer, \
         ai_verdict, ai_feedback, deadline_triggered, bypass_used \
         FROM sessions ORDER BY date ASC",
    )
    .fetch_all(pool)
    .await?;
    rows.iter().map(row_to_session).collect()
}

pub async fn get_session_statuses_for_dates(
    pool: &SqlitePool,
    dates: &[String],
) -> Result<std::collections::HashMap<String, SessionStatus>, AppError> {
    let mut map = std::collections::HashMap::new();
    for date in dates {
        if let Some(row) = sqlx::query("SELECT status FROM sessions WHERE date = ?1")
            .bind(date)
            .fetch_optional(pool)
            .await?
        {
            let status_raw: String = row.try_get("status")?;
            map.insert(date.clone(), SessionStatus::from_db(&status_raw)?);
        }
    }
    Ok(map)
}

pub async fn has_prior_sessions(pool: &SqlitePool, today: &str) -> Result<bool, AppError> {
    let row = sqlx::query("SELECT 1 FROM sessions WHERE date < ?1 LIMIT 1")
        .bind(today)
        .fetch_optional(pool)
        .await?;
    Ok(row.is_some())
}

pub async fn get_last_bookmark(
    pool: &SqlitePool,
    today: &str,
    course: &str,
) -> Result<Option<BookmarkInfo>, AppError> {
    let row = sqlx::query(
        "SELECT date, course, next_problem_pointer
         FROM sessions
         WHERE date < ?1 AND course = ?2 AND TRIM(next_problem_pointer) != ''
         ORDER BY date DESC
         LIMIT 1",
    )
    .bind(today)
    .bind(course)
    .fetch_optional(pool)
    .await?;

    match row {
        Some(r) => Ok(Some(BookmarkInfo {
            date: r.try_get("date")?,
            course: r.try_get("course")?,
            next_problem_pointer: r.try_get("next_problem_pointer")?,
        })),
        None => Ok(None),
    }
}

pub async fn update_attached_images(
    pool: &SqlitePool,
    date: &str,
    images: &[AttachedImage],
) -> Result<SessionRecord, AppError> {
    let attached_json = serde_json::to_string(images)?;
    sqlx::query("UPDATE sessions SET attached_images = ?1 WHERE date = ?2")
        .bind(&attached_json)
        .bind(date)
        .execute(pool)
        .await?;

    get_session_by_date(pool, date)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {date}")))
}

pub async fn get_weekly_schedule(pool: &SqlitePool) -> Result<Vec<ScheduleEntry>, AppError> {
    let rows = sqlx::query(
        "SELECT weekday, course_code, course_label
         FROM weekly_schedule
         ORDER BY weekday ASC",
    )
    .fetch_all(pool)
    .await?;

    let mut entries = Vec::with_capacity(rows.len());
    for row in rows {
        entries.push(ScheduleEntry {
            weekday: row.try_get("weekday")?,
            course_code: row.try_get("course_code")?,
            course_label: row.try_get("course_label")?,
        });
    }
    Ok(entries)
}

pub async fn update_weekly_schedule(
    pool: &SqlitePool,
    entries: &[ScheduleEntry],
) -> Result<Vec<ScheduleEntry>, AppError> {
    if entries.is_empty() {
        return Err(AppError::Validation(
            "weekly schedule update must contain at least one entry".to_string(),
        ));
    }

    let mut seen_weekdays = HashSet::new();
    for entry in entries {
        if !(1..=7).contains(&entry.weekday) {
            return Err(AppError::Validation(format!(
                "invalid weekday {}: must be between 1 and 7",
                entry.weekday
            )));
        }
        if !seen_weekdays.insert(entry.weekday) {
            return Err(AppError::Validation(format!(
                "duplicate weekday {} in schedule update",
                entry.weekday
            )));
        }
        if entry.course_code.trim().is_empty() {
            return Err(AppError::Validation(format!(
                "course_code cannot be empty for weekday {}",
                entry.weekday
            )));
        }
        if entry.course_label.trim().is_empty() {
            return Err(AppError::Validation(format!(
                "course_label cannot be empty for weekday {}",
                entry.weekday
            )));
        }
    }

    let mut tx = pool.begin().await?;
    for entry in entries {
        sqlx::query(
            "INSERT INTO weekly_schedule (weekday, course_code, course_label)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(weekday) DO UPDATE SET
               course_code = excluded.course_code,
               course_label = excluded.course_label",
        )
        .bind(entry.weekday)
        .bind(entry.course_code.trim())
        .bind(entry.course_label.trim())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    get_weekly_schedule(pool).await
}

fn validate_endpoint_url(provider_kind: AiProviderKind, raw_url: &str) -> Result<String, AppError> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        if provider_kind == AiProviderKind::DeterministicLocal {
            return Ok(String::new());
        }
        return Err(AppError::Validation(
            "endpoint_url cannot be empty for network AI providers".to_string(),
        ));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(AppError::Validation(
            "endpoint_url must not contain whitespace or control characters".to_string(),
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err(AppError::Validation(
            "endpoint_url must start with http:// or https://".to_string(),
        ));
    }
    let after_scheme = if lower.starts_with("https://") {
        &trimmed["https://".len()..]
    } else {
        &trimmed["http://".len()..]
    };
    let host_part = after_scheme.split('/').next().unwrap_or("");
    if host_part.is_empty() {
        return Err(AppError::Validation(
            "endpoint_url must include a valid host".to_string(),
        ));
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

pub async fn get_ai_provider_config(pool: &SqlitePool) -> Result<AiProviderConfig, AppError> {
    let row = sqlx::query(
        "SELECT provider_kind, endpoint_url, model, timeout_ms, api_key, enabled
         FROM ai_provider_config
         WHERE id = 1",
    )
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("ai_provider_config row (id = 1) not found".to_string()))?;

    let kind_raw: String = row.try_get("provider_kind")?;
    let enabled_int: i64 = row.try_get("enabled")?;

    Ok(AiProviderConfig {
        provider_kind: AiProviderKind::from_db(&kind_raw)?,
        endpoint_url: row.try_get("endpoint_url")?,
        model: row.try_get("model")?,
        timeout_ms: row.try_get("timeout_ms")?,
        api_key: row
            .try_get::<Option<String>, _>("api_key")?
            .unwrap_or_default(),
        enabled: enabled_int != 0,
    })
}

pub async fn update_ai_provider_config(
    pool: &SqlitePool,
    input: &AiProviderConfigInput,
) -> Result<AiProviderConfig, AppError> {
    let endpoint_url = validate_endpoint_url(input.provider_kind, &input.endpoint_url)?;
    let model = input.model.trim();
    if model.is_empty() {
        return Err(AppError::Validation(
            "model cannot be empty".to_string(),
        ));
    }
    if !(MIN_PROVIDER_TIMEOUT_MS..=MAX_PROVIDER_TIMEOUT_MS).contains(&input.timeout_ms) {
        return Err(AppError::Validation(format!(
            "timeout_ms must be between {MIN_PROVIDER_TIMEOUT_MS} and {MAX_PROVIDER_TIMEOUT_MS}"
        )));
    }

    let existing = get_ai_provider_config(pool).await?;
    let next_api_key = if input.clear_api_key {
        String::new()
    } else if let Some(ref supplied) = input.api_key {
        let trimmed = supplied.trim();
        if trimmed.is_empty() {
            existing.api_key
        } else {
            trimmed.to_string()
        }
    } else {
        existing.api_key
    };

    sqlx::query(
        "UPDATE ai_provider_config
         SET provider_kind = ?1,
             endpoint_url = ?2,
             model = ?3,
             timeout_ms = ?4,
             api_key = ?5,
             enabled = ?6
         WHERE id = 1",
    )
    .bind(input.provider_kind.as_str())
    .bind(&endpoint_url)
    .bind(model)
    .bind(input.timeout_ms)
    .bind(&next_api_key)
    .bind(if input.enabled { 1_i64 } else { 0_i64 })
    .execute(pool)
    .await?;

    get_ai_provider_config(pool).await
}

pub async fn update_session_ai_result(
    pool: &SqlitePool,
    date: &str,
    verdict: AiVerdict,
    feedback_json: &str,
) -> Result<SessionRecord, AppError> {
    sqlx::query(
        "UPDATE sessions
         SET ai_verdict = ?1, ai_feedback = ?2
         WHERE date = ?3",
    )
    .bind(verdict.as_str())
    .bind(feedback_json)
    .bind(date)
    .execute(pool)
    .await?;

    get_session_by_date(pool, date)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {date}")))
}

pub async fn update_session_ai_feedback_override(
    pool: &SqlitePool,
    date: &str,
    verdict: AiVerdict,
    feedback_json: &str,
    bypass_used: i64,
) -> Result<SessionRecord, AppError> {
    sqlx::query(
        "UPDATE sessions
         SET ai_verdict = ?1, ai_feedback = ?2, bypass_used = ?3
         WHERE date = ?4",
    )
    .bind(verdict.as_str())
    .bind(feedback_json)
    .bind(bypass_used)
    .bind(date)
    .execute(pool)
    .await?;

    get_session_by_date(pool, date)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {date}")))
}

pub async fn save_feynman_input_state(
    pool: &SqlitePool,
    date: &str,
    report_syntax: ReportSyntax,
    report_text: &str,
    status: SessionStatus,
) -> Result<SessionRecord, AppError> {
    sqlx::query(
        "UPDATE sessions
         SET report_syntax = ?1, report_text = ?2, status = ?3
         WHERE date = ?4",
    )
    .bind(report_syntax.as_str())
    .bind(report_text)
    .bind(status.as_str())
    .bind(date)
    .execute(pool)
    .await?;

    get_session_by_date(pool, date)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {date}")))
}
