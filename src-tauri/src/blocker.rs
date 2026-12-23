use std::collections::HashSet;

use chrono::{Local, NaiveDate, NaiveTime, Utc};
use sqlx::SqlitePool;

use crate::db;
use crate::engine;
use crate::models::{
    AppError, BlockerBypassPayload, BlockerBypassResult, BlockerPhase, BlockerStatus,
    SessionStatus, EMERGENCY_BYPASS_PHRASE,
};

pub const HOSTS_BLOCK_START: &str = "# BEGIN UFPI-STUDY-TRACKER-BLOCK";
pub const HOSTS_BLOCK_END: &str = "# END UFPI-STUDY-TRACKER-BLOCK";
const SELF_PROTECTED_PROCESS: &str = "ufpi-study-tracker.exe";

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn is_valid_hhmm(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return false;
    }
    if !bytes[0].is_ascii_digit()
        || !bytes[1].is_ascii_digit()
        || !bytes[3].is_ascii_digit()
        || !bytes[4].is_ascii_digit()
    {
        return false;
    }
    let hour = (bytes[0] - b'0') * 10 + (bytes[1] - b'0');
    let minute = (bytes[3] - b'0') * 10 + (bytes[4] - b'0');
    hour <= 23 && minute <= 59
}

pub fn parse_hhmm(value: &str) -> Result<NaiveTime, AppError> {
    if !is_valid_hhmm(value) {
        return Err(AppError::Validation(format!(
            "invalid HH:MM time value '{value}'"
        )));
    }
    let hour = value[0..2]
        .parse::<u32>()
        .map_err(|_| AppError::Validation(format!("invalid hour in '{value}'")))?;
    let minute = value[3..5]
        .parse::<u32>()
        .map_err(|_| AppError::Validation(format!("invalid minute in '{value}'")))?;
    NaiveTime::from_hms_opt(hour, minute, 0)
        .ok_or_else(|| AppError::Validation(format!("invalid time '{value}'")))
}

fn match_blocked_processes(
    running_processes: &[String],
    blocked_processes: &[String],
    allowed_processes: &[String],
) -> Vec<String> {
    let blocked_set: HashSet<String> = blocked_processes
        .iter()
        .map(|p| p.trim().to_ascii_lowercase())
        .filter(|p| !p.is_empty())
        .collect();

    let mut allowed_set: HashSet<String> = allowed_processes
        .iter()
        .map(|p| p.trim().to_ascii_lowercase())
        .filter(|p| !p.is_empty())
        .collect();
    allowed_set.insert(SELF_PROTECTED_PROCESS.to_string());

    let mut seen = HashSet::new();
    let mut matched = Vec::new();
    for raw in running_processes {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_ascii_lowercase();
        if blocked_set.contains(&key) && !allowed_set.contains(&key) && seen.insert(key) {
            matched.push(trimmed.to_string());
        }
    }
    matched.sort_by_key(|a| a.to_ascii_lowercase());
    matched
}

#[cfg(target_os = "windows")]
fn list_running_processes() -> Vec<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let output = match Command::new("tasklist")
        .args(["/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(out) if out.status.success() => out,
        _ => return Vec::new(),
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut names = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(after_quote) = trimmed.strip_prefix('"') {
            if let Some(end_idx) = after_quote.find('"') {
                let proc_name = after_quote[..end_idx].trim();
                if !proc_name.is_empty() {
                    names.push(proc_name.to_string());
                }
            }
        }
    }
    names
}

#[cfg(not(target_os = "windows"))]
fn list_running_processes() -> Vec<String> {
    Vec::new()
}

#[cfg(target_os = "windows")]
fn kill_process_win10(process_name: &str) -> String {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    match Command::new("taskkill")
        .args(["/F", "/IM", process_name])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(out) if out.status.success() => format!("terminated:{process_name}"),
        Ok(out) => format!(
            "taskkill_exit_{}:{process_name}",
            out.status.code().unwrap_or(-1)
        ),
        Err(err) => format!("taskkill_error:{process_name}:{err}"),
    }
}

#[cfg(not(target_os = "windows"))]
fn kill_process_win10(process_name: &str) -> String {
    format!("unsupported_os:{process_name}")
}

#[cfg(target_os = "windows")]
fn windows_hosts_path() -> std::path::PathBuf {
    let system_root =
        std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    std::path::PathBuf::from(system_root)
        .join("System32")
        .join("drivers")
        .join("etc")
        .join("hosts")
}

#[cfg(target_os = "windows")]
fn strip_hosts_marker_block(content: &str) -> (String, bool) {
    // Only remove complete marker pairs. Preserve unrelated lines byte for byte.
    let mut kept = String::new();
    let mut inside = false;
    let mut changed = false;
    for line in content.split_inclusive('\n') {
        match line.trim() {
            HOSTS_BLOCK_START if !inside => inside = true,
            HOSTS_BLOCK_END if inside => {
                changed = true;
                inside = false;
            }
            HOSTS_BLOCK_START | HOSTS_BLOCK_END => return (content.to_owned(), false),
            _ if !inside => kept.push_str(line),
            _ => {}
        }
    }
    if inside {
        return (content.to_owned(), false);
    }
    (kept, changed)
}

#[cfg(target_os = "windows")]
fn is_safe_domain(domain: &str) -> bool {
    let trimmed = domain.trim();
    !trimmed.is_empty()
        && !trimmed.starts_with('#')
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
}

#[cfg(target_os = "windows")]
fn apply_hosts_marker_block(content: &str, domains: &[String]) -> String {
    let (stripped, _) = strip_hosts_marker_block(content);
    if stripped.lines().any(|line| matches!(line.trim(), HOSTS_BLOCK_START | HOSTS_BLOCK_END)) {
        return content.to_owned();
    }
    let safe_domains: Vec<&str> = domains
        .iter()
        .map(|d| d.trim())
        .filter(|d| is_safe_domain(d))
        .collect();

    if safe_domains.is_empty() {
        return stripped;
    }

    let line_ending = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };

    let mut out = stripped;
    if !out.is_empty() {
        if !out.ends_with('\n') {
            out.push_str(line_ending);
        }
    }
    out.push_str(HOSTS_BLOCK_START);
    out.push_str(line_ending);
    for domain in safe_domains {
        out.push_str(&format!("127.0.0.1 {domain}{line_ending}"));
        out.push_str(&format!("::1 {domain}{line_ending}"));
    }
    out.push_str(HOSTS_BLOCK_END);
    out.push_str(line_ending);
    out
}

#[cfg(target_os = "windows")]
fn remove_hosts_block_if_present() -> (bool, bool) {
    let path = windows_hosts_path();
    let content = match std::fs::read_to_string(&path) {
        Ok(c) => c,
        Err(err) => return (true, err.kind() == std::io::ErrorKind::PermissionDenied),
    };
    let (updated, changed) = strip_hosts_marker_block(&content);
    if !changed {
        return (false, false);
    }
    match std::fs::write(&path, updated.as_bytes()) {
        Ok(()) => (false, false),
        Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => (true, true),
        Err(_) => (true, false),
    }
}

#[cfg(not(target_os = "windows"))]
fn remove_hosts_block_if_present() -> (bool, bool) {
    (false, false)
}

#[cfg(target_os = "windows")]
fn ensure_hosts_block(domains: &[String]) -> (bool, bool) {
    let path = windows_hosts_path();
    let content = match std::fs::read_to_string(&path) {
        Ok(c) => c,
        Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => return (false, true),
        Err(_) => return (false, false),
    };
    let updated = apply_hosts_marker_block(&content, domains);
    let block_present = updated.contains(HOSTS_BLOCK_START);
    if updated == content {
        return (block_present, false);
    }
    match std::fs::write(&path, updated.as_bytes()) {
        Ok(()) => (block_present, false),
        Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => (false, true),
        Err(_) => (false, false),
    }
}

#[cfg(not(target_os = "windows"))]
fn ensure_hosts_block(_domains: &[String]) -> (bool, bool) {
    (false, false)
}

// Serialize background ticks, foreground polling and configuration changes.
static BLOCKER_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn release_on_exit(pool: &SqlitePool) -> Result<(), AppError> {
    let _guard = BLOCKER_LOCK.lock().await;
    if !db::get_blocker_config(pool).await?.dry_run {
        let (active, denied) = remove_hosts_block_if_present();
        if active || denied {
            return Err(AppError::Validation("Could not remove the managed hosts block.".into()));
        }
    }
    Ok(())
}

pub async fn update_config(
    pool: &SqlitePool,
    input: &crate::models::BlockerConfigInput,
) -> Result<crate::models::BlockerConfig, AppError> {
    let _guard = BLOCKER_LOCK.lock().await;
    let previous = db::get_blocker_config(pool).await?;
    if !previous.dry_run && input.dry_run {
        let (active, denied) = remove_hosts_block_if_present();
        if active || denied {
            return Err(AppError::Validation("Could not remove the active hosts block before dry-run.".into()));
        }
    }
    db::update_blocker_config(pool, input).await
}

pub async fn evaluate_current_day(
    pool: &SqlitePool,
    today: NaiveDate,
    now: NaiveTime,
) -> Result<BlockerStatus, AppError> {
    let ctx = engine::get_today_context(pool, today).await?;
    evaluate_blocker_tick(pool, today, now, ctx.deadline_exempt(), None).await
}

pub async fn evaluate_blocker_tick(
    pool: &SqlitePool,
    today: NaiveDate,
    now_time: NaiveTime,
    is_buffer_off: bool,
    running_processes_override: Option<Vec<String>>,
) -> Result<BlockerStatus, AppError> {
    let today_str = engine::format_date(today);
    let _guard = BLOCKER_LOCK.lock().await;
    let config = db::get_blocker_config(pool).await?;
    let session = db::get_session_by_date(pool, &today_str).await?;
    let has_bypass = db::has_blocker_bypass_for_date(pool, &today_str).await?;

    let soft_warning_time = parse_hhmm(&config.soft_warning_time)?;
    let deadline_time = parse_hhmm(&config.deadline_time)?;

    let mut deadline_triggered = session
        .as_ref()
        .is_some_and(|s| s.deadline_triggered != 0);
    let bypass_used = has_bypass || session.as_ref().is_some_and(|s| s.bypass_used != 0);

    let mut would_block_processes = Vec::new();
    let mut blocked_actions_taken = Vec::new();


    let (phase, lock_active) = if session
        .as_ref()
        .is_some_and(|s| s.status == SessionStatus::Done)
    {
        (BlockerPhase::UnlockedDone, false)
    } else if has_bypass {
        (BlockerPhase::Bypassed, false)
    } else if is_buffer_off {
        (BlockerPhase::OffDay, false)
    } else if session
        .as_ref()
        .is_some_and(|s| s.status == SessionStatus::Skipped)
        || !config.enabled
    {
        (BlockerPhase::Idle, false)
    } else if let Some(ref active_session) = session {
        if now_time >= deadline_time
            && matches!(
                active_session.status,
                SessionStatus::Pending | SessionStatus::InProgress
            )
        {
            if !deadline_triggered {
                db::set_session_deadline_triggered(pool, &today_str).await?;
                deadline_triggered = true;
            }

            let running = running_processes_override.unwrap_or_else(list_running_processes);
            let matched = match_blocked_processes(
                &running,
                &config.blocked_processes,
                &config.allowed_processes,
            );

            if config.dry_run {
                would_block_processes = matched;
            } else {
                for proc_name in &matched {
                    blocked_actions_taken.push(kill_process_win10(proc_name));
                }
            }

            (BlockerPhase::HardCutoff, true)
        } else if now_time >= soft_warning_time && active_session.status == SessionStatus::Pending {
            (BlockerPhase::SoftWarning, false)
        } else {
            (BlockerPhase::Idle, false)
        }
    } else {
        (BlockerPhase::Idle, false)
    };

    let (hosts_block_active, hosts_elevation_required) = if config.dry_run {
        (false, false)
    } else if lock_active && config.hosts_block_enabled {
        ensure_hosts_block(&config.blocked_domains)
    } else {
        remove_hosts_block_if_present()
    };

    Ok(BlockerStatus {
        armed: config.enabled,
        phase,
        lock_active,
        dry_run: config.dry_run,
        date: today_str,
        soft_warning_time: config.soft_warning_time.clone(),
        deadline_time: config.deadline_time.clone(),
        evaluated_at: Utc::now().to_rfc3339(),
        deadline_triggered,
        bypass_used,
        would_block_processes,
        blocked_actions_taken,
        hosts_elevation_required,
        hosts_block_active,
        config,
    })
}

pub async fn record_emergency_bypass(
    pool: &SqlitePool,
    today: NaiveDate,
    payload: &BlockerBypassPayload,
) -> Result<BlockerBypassResult, AppError> {
    let trimmed_phrase = payload.confirmation_phrase.trim();
    if trimmed_phrase.chars().count() < 30 || trimmed_phrase != EMERGENCY_BYPASS_PHRASE {
        return Err(AppError::Validation(format!(
            "confirmation_phrase must be at least 30 characters and match exactly: \"{EMERGENCY_BYPASS_PHRASE}\""
        )));
    }

    let today_str = engine::format_date(today);
    let session = db::get_session_by_date(pool, &today_str)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {today_str}")))?;

    if session.status.is_terminal() {
        return Err(AppError::ImmutableSession(format!(
            "cannot record emergency bypass for session {today_str} in status {}",
            session.status.as_str()
        )));
    }

    let created_at = Utc::now().to_rfc3339();
    let audit_entry = db::insert_blocker_bypass_audit(
        pool,
        &today_str,
        trimmed_phrase,
        payload.reason.trim(),
        &created_at,
    )
    .await?;

    let updated_session = db::get_session_by_date(pool, &today_str)
        .await?
        .ok_or_else(|| AppError::NotFound(format!("session not found for date {today_str}")))?;

    let blocker_status =
        evaluate_current_day(pool, today, Local::now().time()).await?;

    Ok(BlockerBypassResult {
        session: updated_session,
        audit_entry,
        blocker_status,
    })
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn hosts_cleanup_preserves_other_entries_and_incomplete_markers() {
        let original = "# local\r\n127.0.0.1 localhost\r\n\r\n";
        let domains = vec!["example.test".to_owned()];
        let applied = apply_hosts_marker_block(original, &domains);
        assert_ne!(applied, original);
        assert_eq!(apply_hosts_marker_block(&applied, &domains), applied);
        let with_tail = format!("{applied}# unrelated\n");
        assert_eq!(strip_hosts_marker_block(&with_tail), (format!("{original}# unrelated\n"), true));
        let incomplete = format!("{original}{HOSTS_BLOCK_START}\n# preserve\n");
        assert_eq!(strip_hosts_marker_block(&incomplete), (incomplete.clone(), false));
        assert_eq!(apply_hosts_marker_block(&incomplete, &domains), incomplete);
    }
}
