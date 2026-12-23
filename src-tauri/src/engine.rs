use std::collections::HashMap;

use chrono::{Datelike, Duration, Local, NaiveDate, Utc, Weekday};
use sqlx::{Row, SqlitePool};

use crate::db;
use crate::models::{
    AiProviderKind, AiVerdict, AppError, FeynmanGateFeedback, MarkDonePayload, ReportSyntax,
    SaveDraftPayload, ScheduleEntry, SessionMode, SessionRecord, SessionStatus, TodayContext,
    TERM_END, TERM_START,
};

pub fn parse_date(date_str: &str) -> Result<NaiveDate, AppError> {
    let parsed = NaiveDate::parse_from_str(date_str, "%Y-%m-%d")
        .map_err(|_| AppError::Validation(format!("invalid date format '{date_str}': expected YYYY-MM-DD")))?;
    if format_date(parsed) != date_str {
        return Err(AppError::Validation(format!(
            "invalid date format '{date_str}': expected YYYY-MM-DD"
        )));
    }
    Ok(parsed)
}

pub fn format_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

pub fn local_today() -> NaiveDate {
    Local::now().date_naive()
}

pub fn iso_weekday(date: NaiveDate) -> i64 {
    i64::from(date.weekday().number_from_monday())
}

#[derive(Debug, Clone)]
struct BufferEvaluation {
    is_buffer_off: bool,
    buffer_source_weekday: Option<i64>,
    course_code: String,
    course_label: String,
    friday_done: bool,
}

pub async fn auto_archive_past_sessions(
    pool: &SqlitePool,
    today: NaiveDate,
) -> Result<Vec<String>, AppError> {
    let today_str = format_date(today);
    let rows = sqlx::query(
        "SELECT date FROM sessions
         WHERE date < ?1 AND status IN ('PENDING', 'IN_PROGRESS')
         ORDER BY date ASC",
    )
    .bind(&today_str)
    .fetch_all(pool)
    .await?;

    let mut archived_dates = Vec::with_capacity(rows.len());
    for row in rows {
        archived_dates.push(row.try_get::<String, _>("date")?);
    }

    if !archived_dates.is_empty() {
        sqlx::query(
            "UPDATE sessions
             SET status = 'SKIPPED'
             WHERE date < ?1 AND status IN ('PENDING', 'IN_PROGRESS')",
        )
        .bind(&today_str)
        .execute(pool)
        .await?;
    }

    Ok(archived_dates)
}

async fn is_earned_off_saturday(pool: &SqlitePool, date: NaiveDate) -> Result<bool, AppError> {
    if date.weekday() != Weekday::Sat {
        return Ok(false);
    }
    let weekday_dates: Vec<String> = (1..=5_i64)
        .map(|w| format_date(date - Duration::days(6 - w)))
        .collect();
    let statuses = db::get_session_statuses_for_dates(pool, &weekday_dates).await?;
    Ok(weekday_dates
        .iter()
        .all(|d| statuses.get(d) == Some(&SessionStatus::Done)))
}

async fn evaluate_saturday_buffer(
    pool: &SqlitePool,
    saturday: NaiveDate,
    schedule_map: &HashMap<i64, &ScheduleEntry>,
) -> Result<BufferEvaluation, AppError> {
    let weekday_dates: Vec<String> = (1..=5_i64)
        .map(|w| format_date(saturday - Duration::days(6 - w)))
        .collect();
    let statuses = db::get_session_statuses_for_dates(pool, &weekday_dates).await?;

    let friday_str = &weekday_dates[4];
    let friday_done = statuses.get(friday_str) == Some(&SessionStatus::Done);

    let first_missed_weekday = (1..=5_i64).find(|w| {
        let date_key = &weekday_dates[(*w - 1) as usize];
        statuses.get(date_key) != Some(&SessionStatus::Done)
    });

    match first_missed_weekday {
        None => {
            let sat_entry = schedule_map.get(&6);
            Ok(BufferEvaluation {
                is_buffer_off: true,
                buffer_source_weekday: None,
                course_code: sat_entry
                    .map(|e| e.course_code.clone())
                    .unwrap_or_else(|| "BUFFER".to_string()),
                course_label: sat_entry
                    .map(|e| e.course_label.clone())
                    .unwrap_or_else(|| "Buffer Day".to_string()),
                friday_done: true,
            })
        }
        Some(missed_w) => {
            let missed_entry = schedule_map.get(&missed_w).ok_or_else(|| {
                AppError::NotFound(format!("missing weekly_schedule entry for weekday {missed_w}"))
            })?;
            Ok(BufferEvaluation {
                is_buffer_off: false,
                buffer_source_weekday: Some(missed_w),
                course_code: missed_entry.course_code.clone(),
                course_label: missed_entry.course_label.clone(),
                friday_done,
            })
        }
    }
}

async fn should_trigger_re_entry(
    pool: &SqlitePool,
    today: NaiveDate,
) -> Result<bool, AppError> {
    let today_str = format_date(today);
    if !db::has_prior_sessions(pool, &today_str).await? {
        return Ok(false);
    }

    let yesterday = today - Duration::days(1);
    let yesterday_str = format_date(yesterday);
    let statuses = db::get_session_statuses_for_dates(pool, &[yesterday_str.clone()]).await?;
    let yesterday_done = statuses.get(&yesterday_str) == Some(&SessionStatus::Done);
    if yesterday_done {
        return Ok(false);
    }

    if is_earned_off_saturday(pool, yesterday).await? {
        return Ok(false);
    }

    Ok(true)
}

impl TodayContext {
    pub fn deadline_exempt(&self) -> bool {
        let date = self.session.date.as_str();
        self.is_buffer_off || date < TERM_START || (date <= TERM_END && self.weekday >= 6)
    }
}

pub async fn get_today_context(
    pool: &SqlitePool,
    today: NaiveDate,
) -> Result<TodayContext, AppError> {
    let today_str = format_date(today);
    let weekday = iso_weekday(today);

    let auto_archived_dates = auto_archive_past_sessions(pool, today).await?;

    let schedule = db::get_weekly_schedule(pool).await?;
    let schedule_map: HashMap<i64, &ScheduleEntry> =
        schedule.iter().map(|entry| (entry.weekday, entry)).collect();

    let has_prior = db::has_prior_sessions(pool, &today_str).await?;

    let (buffer_eval, scheduled_label, default_course, default_mode, default_re_entry) =
        if weekday == 6 {
            let eval = evaluate_saturday_buffer(pool, today, &schedule_map).await?;
            let (mode, re_entry) = if eval.is_buffer_off {
                (SessionMode::Floor, false)
            } else if has_prior && !eval.friday_done {
                (SessionMode::ReEntry, true)
            } else {
                (SessionMode::Floor, false)
            };
            let label = eval.course_label.clone();
            let code = eval.course_code.clone();
            (Some(eval), label, code, mode, re_entry)
        } else {
            let entry = schedule_map.get(&weekday).ok_or_else(|| {
                AppError::NotFound(format!("missing weekly_schedule entry for weekday {weekday}"))
            })?;
            let in_term = (TERM_START..=TERM_END).contains(&today_str.as_str());
            let light = in_term && (weekday == 7 || today_str == TERM_END);
            let re_entry = today_str != TERM_START && !light
                && should_trigger_re_entry(pool, today).await?;
            let mode = if light {
                SessionMode::Floor
            } else if re_entry {
                SessionMode::ReEntry
            } else {
                SessionMode::Full
            };
            (
                None,
                if today_str == TERM_END {
                    format!("Revisão leve - {}", entry.course_label)
                } else {
                    entry.course_label.clone()
                },
                entry.course_code.clone(),
                mode,
                re_entry,
            )
        };

    let (session, re_entry_auto_selected) = match db::get_session_by_date(pool, &today_str).await? {
        Some(existing) => {
            let re_entry_active = existing.mode == SessionMode::ReEntry && default_re_entry;
            (existing, re_entry_active)
        }
        None => {
            let new_session = SessionRecord {
                date: today_str.clone(),
                course: default_course,
                mode: default_mode,
                status: SessionStatus::Pending,
                target_minutes: default_mode.target_minutes(),
                actual_minutes: 0,
                report_syntax: ReportSyntax::Typst,
                report_text: String::new(),
                attached_images: Vec::new(),
                next_problem_pointer: String::new(),
                ai_verdict: AiVerdict::NotRun,
                ai_feedback: String::new(),
                deadline_triggered: 0,
                bypass_used: 0,
            };
            // A resume poll and a background tick may open the same day.
            match db::insert_session(pool, &new_session).await {
                Ok(()) => (new_session, default_re_entry),
                Err(err) => {
                    let existing = db::get_session_by_date(pool, &today_str).await?.ok_or(err)?;
                    let auto = existing.mode == SessionMode::ReEntry && default_re_entry;
                    (existing, auto)
                }
            }
        }
    };

    let last_bookmark = db::get_last_bookmark(pool, &today_str, &session.course).await?;

    let (is_buffer_off, buffer_source_weekday) = match buffer_eval {
        Some(eval) => (eval.is_buffer_off, eval.buffer_source_weekday),
        None => (false, None),
    };

    Ok(TodayContext {
        session,
        scheduled_label,
        weekday,
        last_bookmark,
        auto_archived_dates,
        re_entry_auto_selected,
        is_buffer_off,
        buffer_source_weekday,
        term_start: TERM_START.to_string(),
        term_end: TERM_END.to_string(),
    })
}

async fn require_mutable_session(
    pool: &SqlitePool,
    today_str: &str,
) -> Result<SessionRecord, AppError> {
    let session = db::get_session_by_date(pool, today_str)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {today_str}")))?;
    if session.status.is_terminal() {
        return Err(AppError::ImmutableSession(format!(
            "session {today_str} is in terminal status {}",
            session.status.as_str()
        )));
    }
    Ok(session)
}

pub async fn set_session_mode(
    pool: &SqlitePool,
    today: NaiveDate,
    mode: SessionMode,
) -> Result<SessionRecord, AppError> {
    let today_str = format_date(today);
    let _ = require_mutable_session(pool, &today_str).await?;

    sqlx::query("UPDATE sessions SET mode = ?1, target_minutes = ?2,
        ai_verdict = CASE WHEN mode = ?1 THEN ai_verdict ELSE 'NOT_RUN' END,
        ai_feedback = CASE WHEN mode = ?1 THEN ai_feedback ELSE '' END
        WHERE date = ?3 AND status IN ('PENDING','IN_PROGRESS')")
        .bind(mode.as_str())
        .bind(mode.target_minutes())
        .bind(&today_str)
        .execute(pool)
        .await?;

    db::get_session_by_date(pool, &today_str)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {today_str}")))
}

pub async fn start_session(pool: &SqlitePool, today: NaiveDate) -> Result<SessionRecord, AppError> {
    let today_str = format_date(today);
    let session = require_mutable_session(pool, &today_str).await?;

    if session.status == SessionStatus::InProgress {
        return Ok(session);
    }

    sqlx::query("UPDATE sessions SET status = 'IN_PROGRESS' WHERE date = ?1 AND status = 'PENDING'")
        .bind(&today_str)
        .execute(pool)
        .await?;

    db::get_session_by_date(pool, &today_str)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {today_str}")))
}

pub async fn update_session_timer(
    pool: &SqlitePool,
    today: NaiveDate,
    actual_minutes: i64,
) -> Result<SessionRecord, AppError> {
    let today_str = format_date(today);
    let _ = require_mutable_session(pool, &today_str).await?;

    let clamped = actual_minutes.max(0);
    sqlx::query("UPDATE sessions SET actual_minutes = MAX(COALESCE(actual_minutes, 0), ?1) WHERE date = ?2 AND status IN ('PENDING','IN_PROGRESS')")
        .bind(clamped)
        .bind(&today_str)
        .execute(pool)
        .await?;

    db::get_session_by_date(pool, &today_str)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {today_str}")))
}

pub async fn save_session_draft(
    pool: &SqlitePool,
    today: NaiveDate,
    payload: &SaveDraftPayload,
) -> Result<SessionRecord, AppError> {
    let today_str = format_date(today);
    if payload.date != today_str {
        return Err(AppError::Validation(format!(
            "cannot save draft for {} while active date is {today_str}",
            payload.date
        )));
    }
    let _ = require_mutable_session(pool, &today_str).await?;

    sqlx::query(
        "UPDATE sessions
         SET report_syntax = ?1, report_text = ?2, next_problem_pointer = ?3,
             ai_verdict = CASE WHEN report_syntax = ?1 AND report_text = ?2 THEN ai_verdict ELSE 'NOT_RUN' END,
             ai_feedback = CASE WHEN report_syntax = ?1 AND report_text = ?2 THEN ai_feedback ELSE '' END
         WHERE date = ?4 AND status IN ('PENDING','IN_PROGRESS')",
    )
    .bind(payload.report_syntax.as_str())
    .bind(&payload.report_text)
    .bind(&payload.next_problem_pointer)
    .bind(&today_str)
    .execute(pool)
    .await?;

    db::get_session_by_date(pool, &today_str)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {today_str}")))
}

pub async fn mark_session_done(
    pool: &SqlitePool,
    today: NaiveDate,
    payload: &MarkDonePayload,
) -> Result<SessionRecord, AppError> {
    let today_str = format_date(today);
    if payload.date != today_str {
        return Err(AppError::Validation(format!(
            "cannot mark session done for {} while active date is {today_str}",
            payload.date
        )));
    }
    if payload.next_problem_pointer.trim().is_empty() {
        return Err(AppError::Validation(
            "next_problem_pointer is required before marking session DONE".to_string(),
        ));
    }
    let session = require_mutable_session(pool, &today_str).await?;

    let same_report = session.report_text == payload.report_text
        && session.report_syntax == payload.report_syntax;
    let passed = same_report && session.ai_verdict == AiVerdict::Pass;
    if !passed && !payload.manual_gate_override {
        return Err(AppError::Validation(
            "Feynman Gate must return PASS before marking DONE, or enable explicit manual override."
                .to_string(),
        ));
    }

    let (bypass_used, ai_feedback_to_save) = if passed {
        (session.bypass_used, session.ai_feedback.clone())
    } else {
        let trimmed_reason = payload.override_reason.trim();
        let reason_opt = if trimmed_reason.is_empty() {
            Some("Manual gate override enabled.".to_string())
        } else {
            Some(trimmed_reason.to_string())
        };

        let updated_feedback = match serde_json::from_str::<FeynmanGateFeedback>(if same_report { &session.ai_feedback } else { "" }) {
            Ok(mut existing) => {
                existing.override_reason = reason_opt;
                serde_json::to_string(&existing)?
            }
            Err(_) => {
                let minimal = FeynmanGateFeedback {
                    verdict: if same_report { session.ai_verdict } else { AiVerdict::NotRun },
                    summary: "Session completed via explicit manual gate override.".to_string(),
                    missing_points: Vec::new(),
                    follow_up_questions: Vec::new(),
                    syntax_notes: Vec::new(),
                    ig_draft_line: None,
                    provider_kind: AiProviderKind::DeterministicLocal,
                    model: "manual-override".to_string(),
                    fallback_used: false,
                    fallback_reason: None,
                    attempt_number: 0,
                    follow_up_qa: Vec::new(),
                    evaluated_at: Utc::now().to_rfc3339(),
                    override_reason: reason_opt,
                };
                serde_json::to_string(&minimal)?
            }
        };
        (1_i64, updated_feedback)
    };

    let clamped_minutes = payload.actual_minutes.max(0);
    let changed = sqlx::query(
        "UPDATE sessions
         SET status = 'DONE',
             actual_minutes = MAX(COALESCE(actual_minutes, 0), ?1),
             report_syntax = ?2,
             report_text = ?3,
             next_problem_pointer = ?4,
             bypass_used = ?5,
             ai_feedback = ?6,
             ai_verdict = CASE WHEN report_syntax = ?2 AND report_text = ?3 THEN ai_verdict ELSE 'NOT_RUN' END
         WHERE date = ?7 AND status IN ('PENDING','IN_PROGRESS')
           AND ai_verdict = ?8 AND ai_feedback = ?9 AND report_syntax = ?10
           AND report_text = ?11 AND mode = ?12 AND attached_images = ?13 AND bypass_used = ?14",
    )
    .bind(clamped_minutes)
    .bind(payload.report_syntax.as_str())
    .bind(&payload.report_text)
    .bind(&payload.next_problem_pointer)
    .bind(bypass_used)
    .bind(&ai_feedback_to_save)
    .bind(&today_str)
    .bind(session.ai_verdict.as_str())
    .bind(&session.ai_feedback)
    .bind(session.report_syntax.as_str())
    .bind(&session.report_text)
    .bind(session.mode.as_str())
    .bind(serde_json::to_string(&session.attached_images)?)
    .bind(session.bypass_used)
    .execute(pool)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(AppError::Validation("Session changed. Review before completing.".into()));
    }

    db::get_session_by_date(pool, &today_str)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {today_str}")))
}

pub async fn require_mutable_session_for_date(
    pool: &SqlitePool,
    today: NaiveDate,
    target_date: &str,
) -> Result<SessionRecord, AppError> {
    let today_str = format_date(today);
    if target_date != today_str {
        return Err(AppError::Validation(format!(
            "operation targets {target_date} while active date is {today_str}"
        )));
    }
    require_mutable_session(pool, &today_str).await
}
