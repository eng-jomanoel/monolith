use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use chrono::Utc;
use serde::Serialize;
use sqlx::SqlitePool;

use crate::db;
use crate::models::{
    AppError, ExportFormat, ExportResult, FeynmanGateFeedback, SessionRecord, TERM_END, TERM_START,
};

static EXPORT_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
struct JsonExportEnvelope<'a> {
    term_start: &'static str,
    term_end: &'static str,
    exported_at: &'a str,
    session_count: usize,
    sessions: &'a [SessionRecord],
}

fn prepare_exports_dir(app_data_dir: &Path) -> Result<std::path::PathBuf, AppError> {
    let dir = app_data_dir.join("exports");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn export_filename(prefix: &str, ext: &str) -> String {
    let now = Utc::now();
    let seq = EXPORT_SEQ.fetch_add(1, Ordering::Relaxed);
    format!(
        "{prefix}_{}_{seq}.{ext}",
        now.format("%Y%m%dT%H%M%S_%3fZ")
    )
}

pub async fn export_sessions_json(
    pool: &SqlitePool,
    app_data_dir: &Path,
) -> Result<ExportResult, AppError> {
    let sessions = db::get_all_sessions_asc(pool).await?;
    let exported_at = Utc::now().to_rfc3339();
    let exports_dir = prepare_exports_dir(app_data_dir)?;
    let target_path = exports_dir.join(export_filename("sessions_export", "json"));

    let envelope = JsonExportEnvelope {
        term_start: TERM_START,
        term_end: TERM_END,
        exported_at: &exported_at,
        session_count: sessions.len(),
        sessions: &sessions,
    };

    let content = serde_json::to_string_pretty(&envelope)?;
    fs::write(&target_path, content)?;

    Ok(ExportResult {
        file_path: target_path.to_string_lossy().to_string(),
        format: ExportFormat::Json,
        session_count: sessions.len(),
        exported_at,
    })
}

pub async fn export_sessions_markdown(
    pool: &SqlitePool,
    app_data_dir: &Path,
) -> Result<ExportResult, AppError> {
    let sessions = db::get_all_sessions_asc(pool).await?;
    let exported_at = Utc::now().to_rfc3339();
    let exports_dir = prepare_exports_dir(app_data_dir)?;
    let target_path = exports_dir.join(export_filename("sessions_export", "md"));

    let md = render_markdown(&sessions, &exported_at);
    fs::write(&target_path, md)?;

    Ok(ExportResult {
        file_path: target_path.to_string_lossy().to_string(),
        format: ExportFormat::Markdown,
        session_count: sessions.len(),
        exported_at,
    })
}

fn render_markdown(sessions: &[SessionRecord], exported_at: &str) -> String {
    let mut out = String::new();
    out.push_str("# UFPI 2027.1 Study Tracker — Session Export\n\n");
    out.push_str(&format!("- Term window: `{TERM_START}` to `{TERM_END}`\n"));
    out.push_str(&format!("- Exported at: `{exported_at}`\n"));
    out.push_str(&format!("- Total sessions: `{}`\n\n", sessions.len()));

    if sessions.is_empty() {
        out.push_str("No recorded sessions.\n");
        return out;
    }

    for session in sessions {
        out.push_str(&format!("## {} — {}\n\n", session.date, session.course));
        out.push_str(&format!(
            "- Status: `{}`\n- Mode: `{}`\n- Target minutes: `{}`\n- Actual minutes: `{}`\n- Report syntax: `{}`\n- AI verdict: `{}`\n- Bypass used: `{}`\n",
            session.status.as_str(),
            session.mode.as_str(),
            session.target_minutes,
            session.actual_minutes,
            session.report_syntax.as_str(),
            session.ai_verdict.as_str(),
            session.bypass_used,
        ));

        if !session.ai_feedback.trim().is_empty() {
            if let Ok(feedback) = serde_json::from_str::<FeynmanGateFeedback>(&session.ai_feedback) {
                if !feedback.summary.trim().is_empty() {
                    out.push_str(&format!("- AI summary: {}\n", feedback.summary.trim()));
                }
                if feedback.fallback_used {
                    if let Some(reason) = feedback.fallback_reason.as_deref() {
                        if !reason.trim().is_empty() {
                            out.push_str(&format!("- AI fallback reason: {}\n", reason.trim()));
                        }
                    }
                }
                if let Some(reason) = feedback.override_reason.as_deref() {
                    if !reason.trim().is_empty() {
                        out.push_str(&format!("- Manual override reason: {}\n", reason.trim()));
                    }
                }
                if let Some(draft) = feedback.ig_draft_line.as_deref() {
                    if !draft.trim().is_empty() {
                        out.push_str(&format!(
                            "- IG draft line (@eng.jomanoel): {}\n",
                            draft.trim()
                        ));
                    }
                }
            }
        }

        if !session.next_problem_pointer.trim().is_empty() {
            out.push_str(&format!(
                "- Next problem pointer: `{}`\n",
                session.next_problem_pointer.trim()
            ));
        }

        if !session.attached_images.is_empty() {
            out.push_str(&format!(
                "- Attachments ({}):\n",
                session.attached_images.len()
            ));
            for img in &session.attached_images {
                out.push_str(&format!(
                    "  - `{}` ({}, {} bytes)\n",
                    img.filename, img.mime_type, img.size_bytes
                ));
            }
        }

        if !session.report_text.trim().is_empty() {
            let lang = session.report_syntax.as_str();
            out.push_str("\n### Report\n\n");
            out.push_str(&format!("```{lang}\n{}\n```\n", session.report_text));
        }

        out.push('\n');
    }

    out
}
