use std::path::PathBuf;
use std::sync::Mutex;

use chrono::NaiveDate;
use sqlx::SqlitePool;
use tauri::State;

use crate::attachments;
use crate::db;
use crate::engine;
use crate::export;
use crate::feynman;
use crate::models::{
    AiProviderConfigInput, AiProviderConfigView, AppError, ExportResult, FeynmanGateResult,
    FeynmanGateRunPayload, MarkDonePayload, RemoveImagePayload, SaveDraftPayload, SaveImagePayload,
    ScheduleEntry, SessionMode, SessionRecord, StubResponse, TodayContext,
};
use crate::stubs;

pub struct AppState {
    pub pool: SqlitePool,
    pub app_data_dir: PathBuf,
    pub active_date_override: Mutex<Option<NaiveDate>>,
}

impl AppState {
    pub fn new(pool: SqlitePool, app_data_dir: PathBuf) -> Self {
        Self {
            pool,
            app_data_dir,
            active_date_override: Mutex::new(None),
        }
    }

    fn active_today(&self) -> Result<NaiveDate, AppError> {
        let guard = self
            .active_date_override
            .lock()
            .map_err(|_| AppError::Validation("date override lock poisoned".to_string()))?;
        Ok(guard.unwrap_or_else(engine::local_today))
    }

    fn set_override(&self, date: Option<NaiveDate>) -> Result<(), AppError> {
        let mut guard = self
            .active_date_override
            .lock()
            .map_err(|_| AppError::Validation("date override lock poisoned".to_string()))?;
        *guard = date;
        Ok(())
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

#[tauri::command]
pub async fn set_session_mode(
    state: State<'_, AppState>,
    mode: SessionMode,
) -> Result<SessionRecord, AppError> {
    let today = state.active_today()?;
    engine::set_session_mode(&state.pool, today, mode).await
}

#[tauri::command]
pub async fn start_session(state: State<'_, AppState>) -> Result<SessionRecord, AppError> {
    let today = state.active_today()?;
    engine::start_session(&state.pool, today).await
}

#[tauri::command]
pub async fn update_session_timer(
    state: State<'_, AppState>,
    actual_minutes: i64,
) -> Result<SessionRecord, AppError> {
    let today = state.active_today()?;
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
    engine::mark_session_done(&state.pool, today, &payload).await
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
pub fn deadline_blocker_arm() -> StubResponse {
    stubs::deadline_blocker_arm()
}

#[tauri::command]
pub fn lan_sync_start() -> StubResponse {
    stubs::lan_sync_start()
}
