use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, Local, NaiveDate, Utc};
use sqlx::SqlitePool;
use tauri::State;
use tokio::task::JoinHandle;

use crate::attachments;
use crate::blocker;
use crate::db;
use crate::engine;
use crate::export;
use crate::feynman;
use crate::lan_sync::{self, LanSyncServerHandle};
use crate::models::{
    AiProviderConfigInput, AiProviderConfigView, AppError, BlockerArmPayload,
    BlockerBypassAuditEntry, BlockerBypassPayload, BlockerBypassResult, BlockerConfig,
    BlockerConfigInput, BlockerStatus, ExportResult, FeynmanGateResult, FeynmanGateRunPayload,
    LanInboxItem, LanSyncStartPayload, LanSyncStatus, MarkDonePayload, RemoveImagePayload,
    SaveDraftPayload, SaveImagePayload, ScheduleEntry, SessionMode, SessionRecord, TodayContext,
    A36_REQUIRED_ALLOWLIST,
};

const HEARTBEAT_CONNECTED_WINDOW_SECS: i64 = 120;
const BLOCKER_TICK_INTERVAL_SECS: u64 = 30;

// The frontend and the background worker can wake together after suspend.
// Share one evaluation and never replay a backlog of missed ticks.
#[derive(Default)]
struct BlockerMonitor {
    last: tokio::sync::Mutex<Option<BlockerStatus>>,
}

impl BlockerMonitor {
    async fn evaluate(
        &self, pool: &SqlitePool, today: NaiveDate, force: bool,
    ) -> Result<BlockerStatus, AppError> {
        let mut last = self.last.lock().await;
        let now = Local::now();
        if let Some(status) = last.as_ref().filter(|_| !force) {
            if let Ok(at) = DateTime::parse_from_rfc3339(&status.evaluated_at) {
                let age = now.signed_duration_since(at).num_milliseconds();
                if status.date == engine::format_date(today)
                    && (0..29_000).contains(&age)
                    && at.timestamp().div_euclid(60) == now.timestamp().div_euclid(60)
                {
                    return Ok(status.clone());
                }
            }
        }
        let status = blocker::evaluate_current_day(pool, today, now.time()).await?;
        *last = Some(status.clone());
        Ok(status)
    }
}

pub struct AppState {
    pub pool: SqlitePool,
    pub app_data_dir: PathBuf,
    pub date_override: Arc<Mutex<Option<NaiveDate>>>,
    blocker_task: Mutex<Option<JoinHandle<()>>>,
    monitor: Arc<BlockerMonitor>,
    pub lan_server: tokio::sync::Mutex<Option<LanSyncServerHandle>>,
}

impl AppState {
    pub fn new(pool: SqlitePool, app_data_dir: PathBuf) -> Self {
        Self {
            pool,
            app_data_dir,
            date_override: Arc::new(Mutex::new(None)),
            blocker_task: Mutex::new(None),
            monitor: Arc::new(BlockerMonitor::default()),
            lan_server: tokio::sync::Mutex::new(None),
        }
    }

    fn active_today(&self) -> Result<NaiveDate, AppError> {
        let guard = self
            .date_override
            .lock()
            .map_err(|_| AppError::Validation("date override lock poisoned".to_string()))?;
        Ok(guard.unwrap_or_else(engine::local_today))
    }

    fn set_override(&self, date: Option<NaiveDate>) -> Result<(), AppError> {
        let mut guard = self
            .date_override
            .lock()
            .map_err(|_| AppError::Validation("date override lock poisoned".to_string()))?;
        *guard = date;
        Ok(())
    }

    pub async fn start_monitor(&self) -> Result<(), AppError> {
        let mut task = self.blocker_task.lock()
            .map_err(|_| AppError::Validation("blocker task lock poisoned".into()))?;
        if task.as_ref().is_some_and(|handle| !handle.is_finished()) {
            return Ok(());
        }
        let pool = self.pool.clone();
        let monitor = self.monitor.clone();
        let date_override = self.date_override.clone();
        *task = Some(tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(BLOCKER_TICK_INTERVAL_SECS));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                interval.tick().await;
                let today = match date_override.lock() {
                    Ok(day) => day.unwrap_or_else(engine::local_today),
                    Err(_) => break,
                };
                if let Err(err) = monitor.evaluate(&pool, today, false).await {
                    eprintln!("Blocker evaluation failed: {err}");
                }
            }
        }));
        Ok(())
    }

    pub async fn shutdown_monitor(&self) -> Result<(), AppError> {
        let handle = self.blocker_task.lock()
            .map_err(|_| AppError::Validation("blocker task lock poisoned".into()))?.take();
        if let Some(task) = handle {
            task.abort();
            let _ = task.await;
        }
        let mut last = self.monitor.last.lock().await;
        *last = None;
        blocker::release_on_exit(&self.pool).await
    }

    async fn refresh_blocker(&self, force: bool) -> Result<BlockerStatus, AppError> {
        self.start_monitor().await?;
        self.monitor.evaluate(&self.pool, self.active_today()?, force).await
    }

}

#[tauri::command]
pub async fn get_today_context(
    state: State<'_, AppState>,
    override_date: Option<String>,
) -> Result<TodayContext, AppError> {
    let today = match override_date {
        Some(ref date_str) => {
            let parsed = engine::parse_date(date_str)?;
            state.set_override(Some(parsed))?;
            parsed
        }
        None => {
            state.set_override(None)?;
            engine::local_today()
        }
    };
    engine::get_today_context(&state.pool, today).await
}

// Older callers omit expected_date. The desktop supplies its displayed day
// so delayed commands cannot start or update the following day's session.
fn checked_day(today: NaiveDate, expected_date: Option<String>) -> Result<NaiveDate, AppError> {
    if expected_date.is_some_and(|date| date != engine::format_date(today)) {
        return Err(AppError::Validation("The session date changed. Refresh Today.".into()));
    }
    Ok(today)
}

#[cfg(test)]
#[test]
fn stale_timer_day_is_rejected() {
    let day = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
    assert!(checked_day(day, Some("2026-12-21".into())).is_err());
    assert_eq!(checked_day(day, Some(day.to_string())).unwrap(), day);
    assert_eq!(checked_day(day, None).unwrap(), day);
}

#[tauri::command]
pub async fn set_session_mode(
    state: State<'_, AppState>,
    mode: SessionMode,
    expected_date: Option<String>,
) -> Result<SessionRecord, AppError> {
    let today = checked_day(state.active_today()?, expected_date)?;
    engine::set_session_mode(&state.pool, today, mode).await
}

#[tauri::command]
pub async fn start_session(
    state: State<'_, AppState>,
    expected_date: Option<String>,
) -> Result<SessionRecord, AppError> {
    let today = checked_day(state.active_today()?, expected_date)?;
    let session = engine::start_session(&state.pool, today).await?;
    *state.monitor.last.lock().await = None;
    Ok(session)
}

#[tauri::command]
pub async fn update_session_timer(
    state: State<'_, AppState>,
    actual_minutes: i64,
    expected_date: Option<String>,
) -> Result<SessionRecord, AppError> {
    let today = checked_day(state.active_today()?, expected_date)?;
    engine::update_session_timer(&state.pool, today, actual_minutes).await
}

#[tauri::command]
pub async fn save_session_draft(
    state: State<'_, AppState>,
    payload: SaveDraftPayload,
) -> Result<SessionRecord, AppError> {
    let today = state.active_today()?;
    engine::save_session_draft(&state.pool, today, &payload).await
}

#[tauri::command]
pub async fn mark_session_done(
    state: State<'_, AppState>,
    payload: MarkDonePayload,
) -> Result<SessionRecord, AppError> {
    let today = state.active_today()?;
    let session = engine::mark_session_done(&state.pool, today, &payload).await?;

    if let Err(err) = state.refresh_blocker(true).await {
        eprintln!("Could not refresh blocker after completion: {err}");
    }
    Ok(session)
}

#[tauri::command]
pub async fn save_session_image(
    state: State<'_, AppState>,
    payload: SaveImagePayload,
) -> Result<SessionRecord, AppError> {
    let today = state.active_today()?;
    attachments::save_session_image(&state.pool, &state.app_data_dir, today, &payload).await
}

#[tauri::command]
pub async fn remove_session_image(
    state: State<'_, AppState>,
    payload: RemoveImagePayload,
) -> Result<SessionRecord, AppError> {
    let today = state.active_today()?;
    attachments::remove_session_image(&state.pool, &state.app_data_dir, today, &payload).await
}

#[tauri::command]
pub fn read_attachment_data_url(
    state: State<'_, AppState>,
    stored_path: String,
) -> Result<String, AppError> {
    attachments::read_attachment_data_url(&state.app_data_dir, &stored_path)
}

#[tauri::command]
pub async fn get_archive_sessions(
    state: State<'_, AppState>,
) -> Result<Vec<SessionRecord>, AppError> {
    db::get_all_sessions_desc(&state.pool).await
}

#[tauri::command]
pub async fn get_weekly_schedule(
    state: State<'_, AppState>,
) -> Result<Vec<ScheduleEntry>, AppError> {
    db::get_weekly_schedule(&state.pool).await
}

#[tauri::command]
pub async fn update_weekly_schedule(
    state: State<'_, AppState>,
    entries: Vec<ScheduleEntry>,
) -> Result<Vec<ScheduleEntry>, AppError> {
    db::update_weekly_schedule(&state.pool, &entries).await
}

#[tauri::command]
pub async fn export_sessions_json(
    state: State<'_, AppState>,
) -> Result<ExportResult, AppError> {
    export::export_sessions_json(&state.pool, &state.app_data_dir).await
}

#[tauri::command]
pub async fn export_sessions_markdown(
    state: State<'_, AppState>,
) -> Result<ExportResult, AppError> {
    export::export_sessions_markdown(&state.pool, &state.app_data_dir).await
}

#[tauri::command]
pub async fn ai_feynman_gate_run(
    state: State<'_, AppState>,
    payload: FeynmanGateRunPayload,
) -> Result<FeynmanGateResult, AppError> {
    let today = state.active_today()?;
    feynman::run_feynman_gate(&state.pool, &state.app_data_dir, today, &payload).await
}

#[tauri::command]
pub async fn get_ai_provider_config(
    state: State<'_, AppState>,
) -> Result<AiProviderConfigView, AppError> {
    Ok(db::get_ai_provider_config(&state.pool).await?.to_view())
}

#[tauri::command]
pub async fn update_ai_provider_config(
    state: State<'_, AppState>,
    config: AiProviderConfigInput,
) -> Result<AiProviderConfigView, AppError> {
    Ok(db::update_ai_provider_config(&state.pool, &config)
        .await?
        .to_view())
}

#[tauri::command]
pub async fn deadline_blocker_arm(
    state: State<'_, AppState>,
    payload: Option<BlockerArmPayload>,
) -> Result<BlockerStatus, AppError> {
    if let Some(dry_run_override) = payload.and_then(|p| p.dry_run) {
        let existing = db::get_blocker_config(&state.pool).await?;
        let updated_input = BlockerConfigInput {
            enabled: existing.enabled,
            dry_run: dry_run_override,
            soft_warning_time: existing.soft_warning_time,
            deadline_time: existing.deadline_time,
            blocked_processes: existing.blocked_processes,
            allowed_processes: existing.allowed_processes,
            hosts_block_enabled: existing.hosts_block_enabled,
            blocked_domains: existing.blocked_domains,
        };
        let _ = blocker::update_config(&state.pool, &updated_input).await?;
    }

    state.refresh_blocker(true).await
}

#[tauri::command]
pub async fn deadline_blocker_status(
    state: State<'_, AppState>,
) -> Result<BlockerStatus, AppError> {
    state.refresh_blocker(false).await
}

#[tauri::command]
pub async fn deadline_blocker_update_config(
    state: State<'_, AppState>,
    config: BlockerConfigInput,
) -> Result<BlockerConfig, AppError> {
    let updated = blocker::update_config(&state.pool, &config).await?;
    state.refresh_blocker(true).await?;
    Ok(updated)
}

#[tauri::command]
pub async fn deadline_blocker_bypass(
    state: State<'_, AppState>,
    payload: BlockerBypassPayload,
) -> Result<BlockerBypassResult, AppError> {
    let today = state.active_today()?;
    let mut last = state.monitor.last.lock().await;
    let result = blocker::record_emergency_bypass(&state.pool, today, &payload).await?;
    *last = Some(result.blocker_status.clone());
    Ok(result)
}

#[tauri::command]
pub async fn deadline_blocker_audit_log(
    state: State<'_, AppState>,
) -> Result<Vec<BlockerBypassAuditEntry>, AppError> {
    db::get_blocker_bypass_audit_log(&state.pool).await
}

fn is_heartbeat_recent(last_heartbeat_at: &str) -> bool {
    let trimmed = last_heartbeat_at.trim();
    if trimmed.is_empty() {
        return false;
    }
    match DateTime::parse_from_rfc3339(trimmed) {
        Ok(ts) => {
            let elapsed = Utc::now()
                .signed_duration_since(ts.with_timezone(&Utc))
                .num_seconds();
            elapsed <= HEARTBEAT_CONNECTED_WINDOW_SECS
        }
        Err(_) => false,
    }
}

async fn build_lan_sync_status(
    state: &State<'_, AppState>,
    server_guard: &Option<LanSyncServerHandle>,
) -> Result<LanSyncStatus, AppError> {
    let cfg = db::get_lan_sync_config(&state.pool).await?;
    let inbox = db::get_lan_inbox_items(&state.pool).await?;
    let local_ip = lan_sync::detect_local_lan_ip();

    let (running, port, pairing_token) = match server_guard {
        Some(handle) => (
            true,
            handle.bound_addr().port(),
            handle.pairing_token().to_string(),
        ),
        None => (false, cfg.bind_port, cfg.pairing_token.clone()),
    };

    let base_url = format!("http://{local_ip}:{port}");
    let pairing_payload_json =
        lan_sync::build_pairing_payload_json(&local_ip, port, &pairing_token, &cfg.device_name);
    let connected = running && is_heartbeat_recent(&cfg.last_heartbeat_at);

    Ok(LanSyncStatus {
        running,
        local_ip,
        port,
        base_url,
        pairing_token,
        pairing_payload_json,
        device_name: cfg.device_name,
        connected,
        last_heartbeat_at: cfg.last_heartbeat_at,
        last_client_ip: cfg.last_client_ip,
        allowlist: A36_REQUIRED_ALLOWLIST
            .iter()
            .map(|s| s.to_string())
            .collect(),
        inbox_count: inbox.len(),
    })
}

#[tauri::command]
pub async fn lan_sync_start(
    state: State<'_, AppState>,
    payload: Option<LanSyncStartPayload>,
) -> Result<LanSyncStatus, AppError> {
    let mut server_guard = state.lan_server.lock().await;
    if let Some(existing) = server_guard.take() {
        existing.shutdown().await;
    }

    let cfg = db::get_lan_sync_config(&state.pool).await?;
    let requested_port = payload.and_then(|p| p.port).unwrap_or(cfg.bind_port);
    let pairing_token = if cfg.pairing_token.trim().is_empty() {
        lan_sync::generate_pairing_token()
    } else {
        cfg.pairing_token.clone()
    };

    let bind_addr = SocketAddr::from(([0, 0, 0, 0], requested_port));
    let handle = lan_sync::start_lan_sync_server(
        state.pool.clone(),
        state.app_data_dir.clone(),
        bind_addr,
        pairing_token.clone(),
        Arc::clone(&state.date_override),
    )
    .await?;

    let bound_port = handle.bound_addr().port();
    let _ = db::update_lan_sync_config(
        &state.pool,
        true,
        bound_port,
        &pairing_token,
        &cfg.device_name,
    )
    .await?;

    *server_guard = Some(handle);
    build_lan_sync_status(&state, &server_guard).await
}

#[tauri::command]
pub async fn lan_sync_stop(state: State<'_, AppState>) -> Result<LanSyncStatus, AppError> {
    let mut server_guard = state.lan_server.lock().await;
    if let Some(handle) = server_guard.take() {
        handle.shutdown().await;
    }

    let cfg = db::get_lan_sync_config(&state.pool).await?;
    let _ = db::update_lan_sync_config(
        &state.pool,
        false,
        cfg.bind_port,
        &cfg.pairing_token,
        &cfg.device_name,
    )
    .await?;

    build_lan_sync_status(&state, &server_guard).await
}

#[tauri::command]
pub async fn lan_sync_status(state: State<'_, AppState>) -> Result<LanSyncStatus, AppError> {
    let server_guard = state.lan_server.lock().await;
    build_lan_sync_status(&state, &server_guard).await
}

#[tauri::command]
pub async fn lan_sync_rotate_token(state: State<'_, AppState>) -> Result<LanSyncStatus, AppError> {
    let mut server_guard = state.lan_server.lock().await;
    let cfg = db::get_lan_sync_config(&state.pool).await?;
    let new_token = lan_sync::generate_pairing_token();

    if let Some(existing) = server_guard.take() {
        let port = existing.bound_addr().port();
        existing.shutdown().await;
        let bind_addr = SocketAddr::from(([0, 0, 0, 0], port));
        let handle = lan_sync::start_lan_sync_server(
            state.pool.clone(),
            state.app_data_dir.clone(),
            bind_addr,
            new_token.clone(),
            Arc::clone(&state.date_override),
        )
        .await?;
        let bound_port = handle.bound_addr().port();
        let _ = db::update_lan_sync_config(
            &state.pool,
            true,
            bound_port,
            &new_token,
            &cfg.device_name,
        )
        .await?;
        *server_guard = Some(handle);
    } else {
        let _ = db::update_lan_sync_config(
            &state.pool,
            cfg.enabled,
            cfg.bind_port,
            &new_token,
            &cfg.device_name,
        )
        .await?;
    }

    build_lan_sync_status(&state, &server_guard).await
}

#[tauri::command]
pub async fn lan_sync_inbox_list(state: State<'_, AppState>) -> Result<Vec<LanInboxItem>, AppError> {
    db::get_lan_inbox_items(&state.pool).await
}

#[cfg(test)]
mod monitor_tests {
    use super::*;

    #[tokio::test]
    async fn repeated_start_uses_one_worker_and_shutdown_stops_it() {
        let dir = tempfile::tempdir().unwrap();
        let pool = db::init_pool(&dir.path().join("sessions.db")).await.unwrap();
        let state = AppState::new(pool, dir.path().into());
        state.set_override(Some(engine::parse_date("2026-12-22").unwrap())).unwrap();
        state.start_monitor().await.unwrap();
        let id = state.blocker_task.lock().unwrap().as_ref().unwrap().id();
        state.start_monitor().await.unwrap();
        assert_eq!(state.blocker_task.lock().unwrap().as_ref().unwrap().id(), id);
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                if state.monitor.last.lock().await.is_some() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.unwrap();
        let status = state.refresh_blocker(false).await.unwrap();
        assert_eq!(status.date, "2026-12-22");
        assert!(status.dry_run && status.armed);
        state.shutdown_monitor().await.unwrap();
        assert!(state.blocker_task.lock().unwrap().is_none());
        assert!(state.monitor.last.lock().await.is_none());
    }
}
