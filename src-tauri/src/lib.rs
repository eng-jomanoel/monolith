pub mod attachments;
pub mod blocker;
pub mod commands;
pub mod db;
pub mod engine;
pub mod export;
pub mod feynman;
pub mod lan_sync;
pub mod models;

use tauri::Manager;
use tauri_plugin_sql::{Migration, MigrationKind};

use crate::commands::AppState;

pub fn normalize_migration_sql(sql: &str) -> String {
    sql.replace("\r\n", "\n")
}

fn normalize_lf_static(sql: &str) -> &'static str {
    Box::leak(normalize_migration_sql(sql).into_boxed_str())
}

fn build_migrations() -> Vec<Migration> {
    vec![
        Migration {
            version: 1,
            description: "init_sessions",
            sql: normalize_lf_static(db::MIGRATION_001_SQL),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 2,
            description: "settings",
            sql: normalize_lf_static(db::MIGRATION_002_SQL),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "ai_provider_config",
            sql: normalize_lf_static(db::MIGRATION_003_SQL),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "sync_blocker",
            sql: normalize_lf_static(db::MIGRATION_004_SQL),
            kind: MigrationKind::Up,
        },
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let sql_plugin = tauri_plugin_sql::Builder::default()
        .add_migrations("sqlite:study_tracker.db", build_migrations())
        .build();

    tauri::Builder::default()
        .setup(move |app| {
            let config_dir = app.path().app_config_dir()?;
            std::fs::create_dir_all(&config_dir)?;
            let db_path = config_dir.join("study_tracker.db");

            let app_data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_data_dir)?;

            let pool = tauri::async_runtime::block_on(db::init_pool(&db_path))
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error>)?;

            // Preloading SQL first would seed new databases with the legacy Tuesday.
            app.handle().plugin(sql_plugin)?;
            let state = AppState::new(pool, app_data_dir);
            tauri::async_runtime::block_on(state.start_monitor())?;
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_today_context,
            commands::set_session_mode,
            commands::start_session,
            commands::update_session_timer,
            commands::save_session_draft,
            commands::mark_session_done,
            commands::save_session_image,
            commands::remove_session_image,
            commands::read_attachment_data_url,
            commands::get_archive_sessions,
            commands::get_weekly_schedule,
            commands::update_weekly_schedule,
            commands::export_sessions_json,
            commands::export_sessions_markdown,
            commands::ai_feynman_gate_run,
            commands::get_ai_provider_config,
            commands::update_ai_provider_config,
            commands::deadline_blocker_arm,
            commands::deadline_blocker_status,
            commands::deadline_blocker_update_config,
            commands::deadline_blocker_bypass,
            commands::deadline_blocker_audit_log,
            commands::lan_sync_start,
            commands::lan_sync_stop,
            commands::lan_sync_status,
            commands::lan_sync_rotate_token,
            commands::lan_sync_inbox_list,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<AppState>();
                if let Err(err) = tauri::async_runtime::block_on(state.shutdown_monitor()) {
                    eprintln!("Blocker shutdown failed: {err}");
                }
            }
        });
}
