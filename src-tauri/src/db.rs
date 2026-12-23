use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};

use crate::blocker;
use crate::models::{
    AiProviderConfig, AiProviderConfigInput, AiProviderKind, AiVerdict, AppError, AttachedImage,
    BlockerBypassAuditEntry, BlockerConfig, BlockerConfigInput, BookmarkInfo, LanInboxItem,
    LanSyncConfig, ReportSyntax, ScheduleEntry, SessionMode, SessionRecord, SessionStatus,
};

pub const MIGRATION_001_SQL: &str = include_str!("../migrations/001_init_sessions.sql");
pub const MIGRATION_002_SQL: &str = include_str!("../migrations/002_settings.sql");
pub const MIGRATION_003_SQL: &str = include_str!("../migrations/003_ai_provider_config.sql");
pub const MIGRATION_004_SQL: &str = include_str!("../migrations/004_sync_blocker.sql");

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

/// Seed missing weekdays before the SQL plugin replays its immutable historical migration
/// without touching `_sqlx_migrations`, so tauri-plugin-sql's migrator runs cleanly too.
pub async fn apply_schema(pool: &SqlitePool) -> Result<(), AppError> {
    execute_sql_script(pool, MIGRATION_001_SQL).await?;
    execute_sql_script(pool, include_str!("weekly_defaults.sql")).await?;
    execute_sql_script(pool, MIGRATION_003_SQL).await?;
    execute_sql_script(pool, MIGRATION_004_SQL).await?;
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
    Ok(persist_images(pool, date, images, None).await?.0)
}

pub(crate) async fn persist_images(
    pool: &SqlitePool,
    date: &str,
    images: &[AttachedImage],
    source: Option<&str>,
) -> Result<(SessionRecord, Option<LanInboxItem>), AppError> {
    let mut tx = pool.begin().await?;
    let row = sqlx::query(
        "UPDATE sessions SET attached_images = ?1, ai_verdict = 'NOT_RUN', ai_feedback = ''
         WHERE date = ?2 AND status IN ('PENDING','IN_PROGRESS') RETURNING *",
    )
    .bind(serde_json::to_string(images)?)
    .bind(date)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::ImmutableSession("Session is no longer open.".into()))?;
    let session = row_to_session(&row)?;
    let inbox = if let Some(device) = source {
        let image = images.last().ok_or_else(|| AppError::Validation("Missing photo.".into()))?;
        Some(insert_lan_inbox_item(
            &mut *tx, date, &image.filename, &image.stored_path, &image.mime_type,
            image.size_bytes as i64, device, &image.created_at,
        ).await?)
    } else {
        None
    };
    tx.commit().await?;
    Ok((session, inbox))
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

// Compare the evaluated inputs in the write itself. Never hold a database
// transaction open while waiting for a provider.
pub async fn update_session_ai_result(
    pool: &SqlitePool,
    evaluated: &SessionRecord,
    verdict: AiVerdict,
    feedback_json: &str,
) -> Result<SessionRecord, AppError> {
    let row = sqlx::query(
        "UPDATE sessions SET ai_verdict = ?1, ai_feedback = ?2
         WHERE date = ?3 AND status = 'IN_PROGRESS'
           AND report_syntax = ?4 AND report_text = ?5 AND mode = ?6
           AND attached_images = ?7 AND ai_feedback = ?8 AND ai_verdict = 'NOT_RUN'
         RETURNING *",
    )
    .bind(verdict.as_str())
    .bind(feedback_json)
    .bind(&evaluated.date)
    .bind(evaluated.report_syntax.as_str())
    .bind(&evaluated.report_text)
    .bind(evaluated.mode.as_str())
    .bind(serde_json::to_string(&evaluated.attached_images)?)
    .bind(&evaluated.ai_feedback)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::Validation("Session changed during evaluation. Run the gate again.".into()))?;
    row_to_session(&row)
}

pub async fn save_feynman_input_state(
    pool: &SqlitePool,
    date: &str,
    report_syntax: ReportSyntax,
    report_text: &str,
    status: SessionStatus,
) -> Result<SessionRecord, AppError> {
    let row = sqlx::query(
        "UPDATE sessions
         SET report_syntax = ?1, report_text = ?2, status = ?3, ai_verdict = 'NOT_RUN',
             ai_feedback = CASE WHEN report_syntax = ?1 AND report_text = ?2
                                THEN ai_feedback ELSE '' END
         WHERE date = ?4 AND status IN ('PENDING','IN_PROGRESS')
         RETURNING *",
    )
    .bind(report_syntax.as_str())
    .bind(report_text)
    .bind(status.as_str())
    .bind(date)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::Validation("Session is no longer open.".into()))?;
    row_to_session(&row)
}

pub async fn set_session_deadline_triggered(
    pool: &SqlitePool,
    date: &str,
) -> Result<(), AppError> {
    sqlx::query("UPDATE sessions SET deadline_triggered = 1 WHERE date = ?1 AND status IN ('PENDING','IN_PROGRESS')")
        .bind(date)
        .execute(pool)
        .await?;
    Ok(())
}

fn clean_string_list(items: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut cleaned = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_ascii_lowercase();
        if seen.insert(key) {
            cleaned.push(trimmed.to_string());
        }
    }
    cleaned
}

pub async fn get_blocker_config(pool: &SqlitePool) -> Result<BlockerConfig, AppError> {
    let row = sqlx::query(
        "SELECT enabled, dry_run, soft_warning_time, deadline_time,
                blocked_processes, allowed_processes, hosts_block_enabled, blocked_domains
         FROM blocker_config
         WHERE id = 1",
    )
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("blocker_config row (id = 1) not found".to_string()))?;

    let enabled_int: i64 = row.try_get("enabled")?;
    let dry_run_int: i64 = row.try_get("dry_run")?;
    let hosts_enabled_int: i64 = row.try_get("hosts_block_enabled")?;
    let blocked_raw: String = row.try_get("blocked_processes")?;
    let allowed_raw: String = row.try_get("allowed_processes")?;
    let domains_raw: String = row.try_get("blocked_domains")?;

    Ok(BlockerConfig {
        enabled: enabled_int != 0,
        dry_run: dry_run_int != 0,
        soft_warning_time: row.try_get("soft_warning_time")?,
        deadline_time: row.try_get("deadline_time")?,
        blocked_processes: serde_json::from_str(&blocked_raw)?,
        allowed_processes: serde_json::from_str(&allowed_raw)?,
        hosts_block_enabled: hosts_enabled_int != 0,
        blocked_domains: serde_json::from_str(&domains_raw)?,
    })
}

pub async fn update_blocker_config(
    pool: &SqlitePool,
    input: &BlockerConfigInput,
) -> Result<BlockerConfig, AppError> {
    let soft_warning = input.soft_warning_time.trim();
    let deadline = input.deadline_time.trim();

    if !blocker::is_valid_hhmm(soft_warning) {
        return Err(AppError::Validation(format!(
            "invalid soft_warning_time '{soft_warning}': expected HH:MM (00:00..23:59)"
        )));
    }
    if !blocker::is_valid_hhmm(deadline) {
        return Err(AppError::Validation(format!(
            "invalid deadline_time '{deadline}': expected HH:MM (00:00..23:59)"
        )));
    }
    if soft_warning > deadline {
        return Err(AppError::Validation(format!(
            "soft_warning_time ({soft_warning}) must not be later than deadline_time ({deadline})"
        )));
    }

    let blocked_processes = clean_string_list(&input.blocked_processes);
    let allowed_processes = clean_string_list(&input.allowed_processes);
    let blocked_domains = clean_string_list(&input.blocked_domains);

    if blocked_processes.is_empty() {
        return Err(AppError::Validation(
            "blocked_processes must contain at least one process name".to_string(),
        ));
    }
    if allowed_processes.is_empty() {
        return Err(AppError::Validation(
            "allowed_processes must contain at least one process name".to_string(),
        ));
    }

    let blocked_json = serde_json::to_string(&blocked_processes)?;
    let allowed_json = serde_json::to_string(&allowed_processes)?;
    let domains_json = serde_json::to_string(&blocked_domains)?;

    sqlx::query(
        "UPDATE blocker_config
         SET enabled = ?1,
             dry_run = ?2,
             soft_warning_time = ?3,
             deadline_time = ?4,
             blocked_processes = ?5,
             allowed_processes = ?6,
             hosts_block_enabled = ?7,
             blocked_domains = ?8
         WHERE id = 1",
    )
    .bind(if input.enabled { 1_i64 } else { 0_i64 })
    .bind(if input.dry_run { 1_i64 } else { 0_i64 })
    .bind(soft_warning)
    .bind(deadline)
    .bind(&blocked_json)
    .bind(&allowed_json)
    .bind(if input.hosts_block_enabled {
        1_i64
    } else {
        0_i64
    })
    .bind(&domains_json)
    .execute(pool)
    .await?;

    get_blocker_config(pool).await
}

pub async fn insert_blocker_bypass_audit(
    pool: &SqlitePool,
    date: &str,
    confirmation_phrase: &str,
    reason: &str,
    created_at: &str,
) -> Result<BlockerBypassAuditEntry, AppError> {
    // A restart must never leave a bypass flag without its dated audit entry.
    let mut tx = pool.begin().await?;
    let changed = sqlx::query(
        "UPDATE sessions SET bypass_used = 1
         WHERE date = ?1 AND status IN ('PENDING','IN_PROGRESS')",
    )
    .bind(date)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(AppError::ImmutableSession("Session is no longer open.".into()));
    }
    let result = sqlx::query(
        "INSERT INTO blocker_bypass_audit (date, confirmation_phrase, reason, created_at)
         VALUES (?1, ?2, ?3, ?4)",
    )
    .bind(date)
    .bind(confirmation_phrase)
    .bind(reason)
    .bind(created_at)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    let id = result.last_insert_rowid();
    Ok(BlockerBypassAuditEntry {
        id,
        date: date.to_string(),
        confirmation_phrase: confirmation_phrase.to_string(),
        reason: reason.to_string(),
        created_at: created_at.to_string(),
    })
}

pub async fn get_blocker_bypass_audit_log(
    pool: &SqlitePool,
) -> Result<Vec<BlockerBypassAuditEntry>, AppError> {
    let rows = sqlx::query(
        "SELECT id, date, confirmation_phrase, reason, created_at
         FROM blocker_bypass_audit
         ORDER BY created_at DESC, id DESC",
    )
    .fetch_all(pool)
    .await?;

    let mut entries = Vec::with_capacity(rows.len());
    for row in rows {
        entries.push(BlockerBypassAuditEntry {
            id: row.try_get("id")?,
            date: row.try_get("date")?,
            confirmation_phrase: row.try_get("confirmation_phrase")?,
            reason: row
                .try_get::<Option<String>, _>("reason")?
                .unwrap_or_default(),
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(entries)
}

pub async fn has_blocker_bypass_for_date(pool: &SqlitePool, date: &str) -> Result<bool, AppError> {
    let row = sqlx::query("SELECT 1 FROM blocker_bypass_audit WHERE date = ?1 LIMIT 1")
        .bind(date)
        .fetch_optional(pool)
        .await?;
    Ok(row.is_some())
}

pub async fn get_lan_sync_config(pool: &SqlitePool) -> Result<LanSyncConfig, AppError> {
    let row = sqlx::query(
        "SELECT enabled, bind_port, pairing_token, device_name, last_heartbeat_at, last_client_ip
         FROM lan_sync_config
         WHERE id = 1",
    )
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound("lan_sync_config row (id = 1) not found".to_string()))?;

    let enabled_int: i64 = row.try_get("enabled")?;
    let port_int: i64 = row.try_get("bind_port")?;
    let bind_port = u16::try_from(port_int)
        .map_err(|_| AppError::Validation(format!("invalid stored bind_port: {port_int}")))?;

    Ok(LanSyncConfig {
        enabled: enabled_int != 0,
        bind_port,
        pairing_token: row
            .try_get::<Option<String>, _>("pairing_token")?
            .unwrap_or_default(),
        device_name: row
            .try_get::<Option<String>, _>("device_name")?
            .unwrap_or_else(|| "Samsung Galaxy A36".to_string()),
        last_heartbeat_at: row
            .try_get::<Option<String>, _>("last_heartbeat_at")?
            .unwrap_or_default(),
        last_client_ip: row
            .try_get::<Option<String>, _>("last_client_ip")?
            .unwrap_or_default(),
    })
}

pub async fn update_lan_sync_config(
    pool: &SqlitePool,
    enabled: bool,
    bind_port: u16,
    pairing_token: &str,
    device_name: &str,
) -> Result<LanSyncConfig, AppError> {
    let clean_device = {
        let trimmed = device_name.trim();
        if trimmed.is_empty() {
            "Samsung Galaxy A36"
        } else {
            trimmed
        }
    };

    sqlx::query(
        "UPDATE lan_sync_config
         SET enabled = ?1,
             bind_port = ?2,
             pairing_token = ?3,
             device_name = ?4
         WHERE id = 1",
    )
    .bind(if enabled { 1_i64 } else { 0_i64 })
    .bind(i64::from(bind_port))
    .bind(pairing_token.trim())
    .bind(clean_device)
    .execute(pool)
    .await?;

    get_lan_sync_config(pool).await
}

pub async fn record_lan_heartbeat(
    pool: &SqlitePool,
    client_ip: &str,
    device_name: Option<&str>,
    timestamp: &str,
) -> Result<LanSyncConfig, AppError> {
    if let Some(name) = device_name.map(str::trim).filter(|s| !s.is_empty()) {
        sqlx::query(
            "UPDATE lan_sync_config
             SET last_heartbeat_at = ?1,
                 last_client_ip = ?2,
                 device_name = ?3
             WHERE id = 1",
        )
        .bind(timestamp)
        .bind(client_ip)
        .bind(name)
        .execute(pool)
        .await?;
    } else {
        sqlx::query(
            "UPDATE lan_sync_config
             SET last_heartbeat_at = ?1,
                 last_client_ip = ?2
             WHERE id = 1",
        )
        .bind(timestamp)
        .bind(client_ip)
        .execute(pool)
        .await?;
    }

    get_lan_sync_config(pool).await
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_lan_inbox_item<'a>(
    pool: impl sqlx::Executor<'a, Database = sqlx::Sqlite>,
    date: &str,
    filename: &str,
    stored_path: &str,
    mime_type: &str,
    size_bytes: i64,
    source_device: &str,
    received_at: &str,
) -> Result<LanInboxItem, AppError> {
    let result = sqlx::query(
        "INSERT INTO lan_sync_inbox (
            date, filename, stored_path, mime_type, size_bytes, source_device, received_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(date)
    .bind(filename)
    .bind(stored_path)
    .bind(mime_type)
    .bind(size_bytes)
    .bind(source_device)
    .bind(received_at)
    .execute(pool)
    .await?;

    let id = result.last_insert_rowid();
    Ok(LanInboxItem {
        id,
        date: date.to_string(),
        filename: filename.to_string(),
        stored_path: stored_path.to_string(),
        mime_type: mime_type.to_string(),
        size_bytes,
        source_device: source_device.to_string(),
        received_at: received_at.to_string(),
    })
}

pub async fn get_lan_inbox_items(pool: &SqlitePool) -> Result<Vec<LanInboxItem>, AppError> {
    let rows = sqlx::query(
        "SELECT id, date, filename, stored_path, mime_type, size_bytes, source_device, received_at
         FROM lan_sync_inbox
         ORDER BY id DESC",
    )
    .fetch_all(pool)
    .await?;

    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        items.push(LanInboxItem {
            id: row.try_get("id")?,
            date: row.try_get("date")?,
            filename: row.try_get("filename")?,
            stored_path: row.try_get("stored_path")?,
            mime_type: row.try_get("mime_type")?,
            size_bytes: row.try_get("size_bytes")?,
            source_device: row
                .try_get::<Option<String>, _>("source_device")?
                .unwrap_or_else(|| "Samsung Galaxy A36".to_string()),
            received_at: row.try_get("received_at")?,
        });
    }
    Ok(items)
}
