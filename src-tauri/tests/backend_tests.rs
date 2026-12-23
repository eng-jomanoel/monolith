use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::NaiveDate;
use sqlx::Row;
use tempfile::TempDir;

use ufpi_study_tracker_lib::attachments;
use ufpi_study_tracker_lib::db;
use ufpi_study_tracker_lib::engine;
use ufpi_study_tracker_lib::export;
use ufpi_study_tracker_lib::models::{
    AiVerdict, AppError, ExportFormat, MarkDonePayload, RemoveImagePayload, ReportSyntax,
    SaveDraftPayload, SaveImagePayload, ScheduleEntry, SessionMode, SessionRecord, SessionStatus,
};

fn d(s: &str) -> NaiveDate {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").expect("valid test date")
}

async fn setup_env() -> (TempDir, sqlx::SqlitePool, std::path::PathBuf) {
    let tmp = TempDir::new().expect("create temp dir");
    let db_path = tmp.path().join("config").join("study_tracker.db");
    let app_data_dir = tmp.path().join("data");
    std::fs::create_dir_all(&app_data_dir).expect("create app_data_dir");
    let pool = db::init_pool(&db_path).await.expect("init pool");
    (tmp, pool, app_data_dir)
}

async fn insert_done_session(pool: &sqlx::SqlitePool, date: &str, course: &str, pointer: &str) {
    let session = SessionRecord {
        date: date.to_string(),
        course: course.to_string(),
        mode: SessionMode::Full,
        status: SessionStatus::Done,
        target_minutes: 90,
        actual_minutes: 90,
        report_syntax: ReportSyntax::Typst,
        report_text: "Worked through equilibrium equations.".to_string(),
        attached_images: Vec::new(),
        next_problem_pointer: pointer.to_string(),
        ai_verdict: AiVerdict::NotRun,
        ai_feedback: String::new(),
        deadline_triggered: 0,
        bypass_used: 0,
    };
    db::insert_session(pool, &session)
        .await
        .expect("insert done session");
}

#[tokio::test]
async fn migration_idempotency_and_exact_14_sessions_columns() {
    let (_tmp, pool, _data_dir) = setup_env().await;

    // Running apply_schema multiple times must remain idempotent.
    db::apply_schema(&pool).await.expect("second apply_schema");
    db::apply_schema(&pool).await.expect("third apply_schema");

    // Must NOT create _sqlx_migrations table.
    let sqlx_mig = sqlx::query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_sqlx_migrations'",
    )
    .fetch_optional(&pool)
    .await
    .expect("query sqlite_master");
    assert!(
        sqlx_mig.is_none(),
        "apply_schema must not create _sqlx_migrations"
    );

    // Verify exact 14 columns in sessions table.
    let rows = sqlx::query("PRAGMA table_info(sessions)")
        .fetch_all(&pool)
        .await
        .expect("pragma table_info");
    let cols: Vec<String> = rows.iter().map(|r| r.get::<String, _>("name")).collect();
    assert_eq!(
        cols,
        vec![
            "date",
            "course",
            "mode",
            "status",
            "target_minutes",
            "actual_minutes",
            "report_syntax",
            "report_text",
            "attached_images",
            "next_problem_pointer",
            "ai_verdict",
            "ai_feedback",
            "deadline_triggered",
            "bypass_used",
        ]
    );

    // Verify default 7 weekly_schedule entries are seeded.
    let schedule = db::get_weekly_schedule(&pool)
        .await
        .expect("get_weekly_schedule");
    assert_eq!(schedule.len(), 7);
    assert_eq!(schedule[0].course_code, "CEM/CT024");
    assert_eq!(schedule[4].course_code, "MOCK");
    assert_eq!(schedule[5].course_code, "BUFFER");
    assert_eq!(schedule[6].course_code, "RESET");

    // Verify 003_ai_provider_config.sql creates ai_provider_config and seeds id = 1 idempotently.
    assert!(
        !db::MIGRATION_003_SQL.trim().is_empty(),
        "MIGRATION_003_SQL must be non-empty"
    );
    let ai_rows = sqlx::query(
        "SELECT id, provider_kind, endpoint_url, model, timeout_ms, api_key, enabled \
         FROM ai_provider_config",
    )
    .fetch_all(&pool)
    .await
    .expect("query ai_provider_config");
    assert_eq!(
        ai_rows.len(),
        1,
        "ai_provider_config must contain exactly one seeded row after repeated apply_schema"
    );
    assert_eq!(ai_rows[0].get::<i64, _>("id"), 1);
    assert_eq!(ai_rows[0].get::<String, _>("provider_kind"), "ollama");
    assert_eq!(
        ai_rows[0].get::<String, _>("endpoint_url"),
        "http://127.0.0.1:11434"
    );
    assert_eq!(
        ai_rows[0].get::<String, _>("model"),
        "qwen2.5:7b-instruct"
    );
    assert_eq!(ai_rows[0].get::<i64, _>("timeout_ms"), 25000);
    assert_eq!(ai_rows[0].get::<String, _>("api_key"), "");
    assert_eq!(ai_rows[0].get::<i64, _>("enabled"), 1);

    // Verify CHECK (id = 1) rejects inserting a second config row.
    let second_insert = sqlx::query(
        "INSERT INTO ai_provider_config (id, provider_kind, endpoint_url, model, timeout_ms, api_key, enabled) \
         VALUES (2, 'ollama', 'http://127.0.0.1:11434', 'qwen2.5:7b-instruct', 25000, '', 1)",
    )
    .execute(&pool)
    .await;
    assert!(
        second_insert.is_err(),
        "ai_provider_config CHECK (id = 1) must reject id = 2"
    );

    // Verify 004_sync_blocker.sql creates blocker/lan_sync tables and seeds id = 1 idempotently.
    assert!(
        !db::MIGRATION_004_SQL.trim().is_empty(),
        "MIGRATION_004_SQL must be non-empty"
    );

    let blocker_rows = sqlx::query(
        "SELECT id, enabled, dry_run, soft_warning_time, deadline_time, \
         blocked_processes, allowed_processes, hosts_block_enabled, blocked_domains \
         FROM blocker_config",
    )
    .fetch_all(&pool)
    .await
    .expect("query blocker_config");
    assert_eq!(
        blocker_rows.len(),
        1,
        "blocker_config must contain exactly one seeded row after repeated apply_schema"
    );
    assert_eq!(blocker_rows[0].get::<i64, _>("id"), 1);
    assert_eq!(blocker_rows[0].get::<i64, _>("enabled"), 1);
    assert_eq!(blocker_rows[0].get::<i64, _>("dry_run"), 1);
    assert_eq!(
        blocker_rows[0].get::<String, _>("soft_warning_time"),
        "19:00"
    );
    assert_eq!(blocker_rows[0].get::<String, _>("deadline_time"), "20:00");
    assert_eq!(blocker_rows[0].get::<i64, _>("hosts_block_enabled"), 0);
    let blocked_procs: Vec<String> =
        serde_json::from_str(&blocker_rows[0].get::<String, _>("blocked_processes"))
            .expect("parse blocked_processes JSON");
    assert!(blocked_procs.contains(&"Discord.exe".to_string()));
    assert!(blocked_procs.contains(&"Steam.exe".to_string()));
    let allowed_procs: Vec<String> =
        serde_json::from_str(&blocker_rows[0].get::<String, _>("allowed_processes"))
            .expect("parse allowed_processes JSON");
    assert!(allowed_procs.contains(&"ufpi-study-tracker.exe".to_string()));
    assert!(allowed_procs.contains(&"Code.exe".to_string()));
    let blocked_domains: Vec<String> =
        serde_json::from_str(&blocker_rows[0].get::<String, _>("blocked_domains"))
            .expect("parse blocked_domains JSON");
    assert!(!blocked_domains.is_empty());

    let second_blocker = sqlx::query(
        "INSERT INTO blocker_config (id, enabled, dry_run, soft_warning_time, deadline_time, \
         blocked_processes, allowed_processes, hosts_block_enabled, blocked_domains) \
         VALUES (2, 1, 1, '19:00', '20:00', '[]', '[]', 0, '[]')",
    )
    .execute(&pool)
    .await;
    assert!(
        second_blocker.is_err(),
        "blocker_config CHECK (id = 1) must reject id = 2"
    );

    let audit_cols: Vec<String> = sqlx::query("PRAGMA table_info(blocker_bypass_audit)")
        .fetch_all(&pool)
        .await
        .expect("pragma blocker_bypass_audit")
        .iter()
        .map(|r| r.get::<String, _>("name"))
        .collect();
    assert_eq!(
        audit_cols,
        vec!["id", "date", "confirmation_phrase", "reason", "created_at"]
    );

    let lan_rows = sqlx::query(
        "SELECT id, enabled, bind_port, pairing_token, device_name, last_heartbeat_at, last_client_ip \
         FROM lan_sync_config",
    )
    .fetch_all(&pool)
    .await
    .expect("query lan_sync_config");
    assert_eq!(
        lan_rows.len(),
        1,
        "lan_sync_config must contain exactly one seeded row after repeated apply_schema"
    );
    assert_eq!(lan_rows[0].get::<i64, _>("id"), 1);
    assert_eq!(lan_rows[0].get::<i64, _>("enabled"), 0);
    assert_eq!(lan_rows[0].get::<i64, _>("bind_port"), 47360);
    assert_eq!(lan_rows[0].get::<String, _>("pairing_token"), "");
    assert_eq!(
        lan_rows[0].get::<String, _>("device_name"),
        "Samsung Galaxy A36"
    );
    assert_eq!(lan_rows[0].get::<String, _>("last_heartbeat_at"), "");
    assert_eq!(lan_rows[0].get::<String, _>("last_client_ip"), "");

    let second_lan = sqlx::query(
        "INSERT INTO lan_sync_config (id, enabled, bind_port, pairing_token, device_name, last_heartbeat_at, last_client_ip) \
         VALUES (2, 0, 47360, '', 'Samsung Galaxy A36', '', '')",
    )
    .execute(&pool)
    .await;
    assert!(
        second_lan.is_err(),
        "lan_sync_config CHECK (id = 1) must reject id = 2"
    );

    let inbox_cols: Vec<String> = sqlx::query("PRAGMA table_info(lan_sync_inbox)")
        .fetch_all(&pool)
        .await
        .expect("pragma lan_sync_inbox")
        .iter()
        .map(|r| r.get::<String, _>("name"))
        .collect();
    assert_eq!(
        inbox_cols,
        vec![
            "id",
            "date",
            "filename",
            "stored_path",
            "mime_type",
            "size_bytes",
            "source_device",
            "received_at",
        ]
    );
}

#[tokio::test]
async fn day1_defaults_full_weekday_and_floor_saturday() {
    let (_tmp, pool, _data_dir) = setup_env().await;

    // Day 1 on Monday 2026-12-21 -> FULL (90 min), no RE_ENTRY.
    let ctx = engine::get_today_context(&pool, d("2026-12-21"))
        .await
        .expect("day1 mon");
    assert_eq!(ctx.weekday, 1);
    assert_eq!(ctx.session.course, "CEM/CT024");
    assert_eq!(ctx.session.mode, SessionMode::Full);
    assert_eq!(ctx.session.status, SessionStatus::Pending);
    assert_eq!(ctx.session.target_minutes, 90);
    assert!(!ctx.re_entry_auto_selected);
    assert!(!ctx.is_buffer_off);
    assert_eq!(ctx.buffer_source_weekday, None);
    assert_eq!(ctx.term_start, "2027-01-04");
    assert_eq!(ctx.term_end, "2027-03-08");

    // Separate fresh DB where Day 1 is Saturday 2026-12-26 -> 15 min FLOOR.
    let (_tmp2, pool2, _data_dir2) = setup_env().await;
    let sat_ctx = engine::get_today_context(&pool2, d("2026-12-26"))
        .await
        .expect("day1 sat");
    assert_eq!(sat_ctx.weekday, 6);
    assert_eq!(sat_ctx.session.mode, SessionMode::Floor);
    assert_eq!(sat_ctx.session.target_minutes, 15);
    assert!(!sat_ctx.is_buffer_off);
    assert_eq!(sat_ctx.buffer_source_weekday, Some(1));
    assert_eq!(sat_ctx.session.course, "CEM/CT024");
}

#[tokio::test]
async fn past_day_auto_archive_and_zero_rollover_debt() {
    let (_tmp, pool, _data_dir) = setup_env().await;

    // Seed Mon DONE, Tue PENDING, Wed IN_PROGRESS.
    insert_done_session(&pool, "2026-12-21", "CEM/CT024", "Beer Ch.3 Problem 3.12").await;

    let tue_pending = SessionRecord {
        date: "2026-12-22".to_string(),
        course: "CAD/CAREER".to_string(),
        mode: SessionMode::Full,
        status: SessionStatus::Pending,
        target_minutes: 90,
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
    db::insert_session(&pool, &tue_pending).await.unwrap();

    let wed_in_progress = SessionRecord {
        date: "2026-12-23".to_string(),
        course: "CEM/CT031".to_string(),
        mode: SessionMode::Full,
        status: SessionStatus::InProgress,
        target_minutes: 90,
        actual_minutes: 25,
        report_syntax: ReportSyntax::Typst,
        report_text: "Partial notes".to_string(),
        attached_images: Vec::new(),
        next_problem_pointer: String::new(),
        ai_verdict: AiVerdict::NotRun,
        ai_feedback: String::new(),
        deadline_triggered: 0,
        bypass_used: 0,
    };
    db::insert_session(&pool, &wed_in_progress).await.unwrap();

    // Opening on Thursday 2026-12-24 archives Tue & Wed to SKIPPED, leaves Mon DONE.
    let ctx = engine::get_today_context(&pool, d("2026-12-24"))
        .await
        .expect("thu context");
    assert_eq!(ctx.auto_archived_dates, vec!["2026-12-22", "2026-12-23"]);

    let mon = db::get_session_by_date(&pool, "2026-12-21")
        .await
        .unwrap()
        .unwrap();
    let tue = db::get_session_by_date(&pool, "2026-12-22")
        .await
        .unwrap()
        .unwrap();
    let wed = db::get_session_by_date(&pool, "2026-12-23")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(mon.status, SessionStatus::Done);
    assert_eq!(tue.status, SessionStatus::Skipped);
    assert_eq!(wed.status, SessionStatus::Skipped);

    // Zero rollover debt: Thursday gets its own scheduled course (CEM/CT032) with RE_ENTRY 15 min.
    assert_eq!(ctx.session.course, "CEM/CT032");
    assert_eq!(ctx.session.mode, SessionMode::ReEntry);
    assert_eq!(ctx.session.target_minutes, 15);
    assert!(ctx.re_entry_auto_selected);
}

#[tokio::test]
async fn re_entry_auto_selection_and_manual_upgrade_to_full() {
    let (_tmp, pool, _data_dir) = setup_env().await;

    // Mon DONE, skip Tue completely (gap), open Wed 2026-12-23.
    insert_done_session(&pool, "2026-12-21", "CEM/CT024", "Ex 4.1").await;

    let wed = engine::get_today_context(&pool, d("2026-12-23"))
        .await
        .expect("wed ctx");
    assert_eq!(wed.session.course, "CEM/CT031");
    assert_eq!(wed.session.mode, SessionMode::ReEntry);
    assert_eq!(wed.session.target_minutes, 15);
    assert!(wed.re_entry_auto_selected);

    // Refreshing context while still RE_ENTRY keeps flag true.
    let wed_again = engine::get_today_context(&pool, d("2026-12-23"))
        .await
        .unwrap();
    assert_eq!(wed_again.session.mode, SessionMode::ReEntry);
    assert!(wed_again.re_entry_auto_selected);

    // Manual upgrade RE_ENTRY -> FULL (90 min).
    let upgraded = engine::set_session_mode(&pool, d("2026-12-23"), SessionMode::Full)
        .await
        .expect("upgrade to full");
    assert_eq!(upgraded.mode, SessionMode::Full);
    assert_eq!(upgraded.target_minutes, 90);

    // Context now reflects FULL without re_entry_auto_selected.
    let after_upgrade = engine::get_today_context(&pool, d("2026-12-23"))
        .await
        .unwrap();
    assert_eq!(after_upgrade.session.mode, SessionMode::Full);
    assert_eq!(after_upgrade.session.target_minutes, 90);
    assert!(!after_upgrade.re_entry_auto_selected);

    // Switch to FLOOR (15 min) while still non-terminal.
    let floor = engine::set_session_mode(&pool, d("2026-12-23"), SessionMode::Floor)
        .await
        .expect("switch to floor");
    assert_eq!(floor.mode, SessionMode::Floor);
    assert_eq!(floor.target_minutes, 15);
}

#[tokio::test]
async fn earned_off_saturday_and_sunday_no_re_entry() {
    let (_tmp, pool, _data_dir) = setup_env().await;

    // Complete all 5 weekdays Mon 2026-12-21 .. Fri 2026-12-25.
    insert_done_session(&pool, "2026-12-21", "CEM/CT024", "Ptr Mon").await;
    insert_done_session(&pool, "2026-12-22", "CAD/CAREER", "Ptr Tue").await;
    insert_done_session(&pool, "2026-12-23", "CEM/CT031", "Ptr Wed").await;
    insert_done_session(&pool, "2026-12-24", "CEM/CT032", "Ptr Thu").await;
    insert_done_session(&pool, "2026-12-25", "MOCK", "Ptr Fri").await;

    // Saturday 2026-12-26 is an earned OFF Buffer Day.
    let sat = engine::get_today_context(&pool, d("2026-12-26"))
        .await
        .expect("sat ctx");
    assert!(sat.is_buffer_off);
    assert_eq!(sat.buffer_source_weekday, None);
    assert_eq!(sat.session.course, "BUFFER");
    assert_eq!(sat.session.mode, SessionMode::Floor);
    assert_eq!(sat.session.target_minutes, 15);
    assert!(!sat.re_entry_auto_selected);

    // User does NOT complete Saturday; Sunday 2026-12-27 archives Sat to SKIPPED
    // but must NOT trigger RE_ENTRY because Saturday was earned OFF.
    let sun = engine::get_today_context(&pool, d("2026-12-27"))
        .await
        .expect("sun ctx");
    assert_eq!(sun.auto_archived_dates, vec!["2026-12-26"]);
    assert_eq!(sun.session.course, "RESET");
    assert_eq!(sun.session.mode, SessionMode::Full);
    assert_eq!(sun.session.target_minutes, 90);
    assert!(!sun.re_entry_auto_selected);
}

#[tokio::test]
async fn saturday_buffer_picks_earliest_missed_weekday_and_friday_re_entry() {
    // Case A: Mon missed, Tue-Fri DONE -> source = 1 (CEM/CT024), mode = FLOOR (15 min).
    let (_tmp1, pool1, _d1) = setup_env().await;
    insert_done_session(&pool1, "2026-12-22", "CAD/CAREER", "Ptr Tue").await;
    insert_done_session(&pool1, "2026-12-23", "CEM/CT031", "Ptr Wed").await;
    insert_done_session(&pool1, "2026-12-24", "CEM/CT032", "Ptr Thu").await;
    insert_done_session(&pool1, "2026-12-25", "MOCK", "Ptr Fri").await;

    let sat_a = engine::get_today_context(&pool1, d("2026-12-26"))
        .await
        .unwrap();
    assert!(!sat_a.is_buffer_off);
    assert_eq!(sat_a.buffer_source_weekday, Some(1));
    assert_eq!(sat_a.session.course, "CEM/CT024");
    assert_eq!(sat_a.session.mode, SessionMode::Floor);
    assert_eq!(sat_a.session.target_minutes, 15);
    assert!(!sat_a.re_entry_auto_selected);

    // Case B: Mon-Thu DONE, Fri missed -> source = 5 (MOCK), mode = RE_ENTRY (15 min).
    let (_tmp2, pool2, _d2) = setup_env().await;
    insert_done_session(&pool2, "2026-12-21", "CEM/CT024", "Ptr Mon").await;
    insert_done_session(&pool2, "2026-12-22", "CAD/CAREER", "Ptr Tue").await;
    insert_done_session(&pool2, "2026-12-23", "CEM/CT031", "Ptr Wed").await;
    insert_done_session(&pool2, "2026-12-24", "CEM/CT032", "Ptr Thu").await;

    let sat_b = engine::get_today_context(&pool2, d("2026-12-26"))
        .await
        .unwrap();
    assert!(!sat_b.is_buffer_off);
    assert_eq!(sat_b.buffer_source_weekday, Some(5));
    assert_eq!(sat_b.session.course, "MOCK");
    assert_eq!(sat_b.session.mode, SessionMode::ReEntry);
    assert_eq!(sat_b.session.target_minutes, 15);
    assert!(sat_b.re_entry_auto_selected);

    // Sunday after non-earned Saturday (that wasn't completed) MUST trigger RE_ENTRY.
    let sun_b = engine::get_today_context(&pool2, d("2026-12-27"))
        .await
        .unwrap();
    assert_eq!(sun_b.session.course, "RESET");
    assert_eq!(sun_b.session.mode, SessionMode::ReEntry);
    assert_eq!(sun_b.session.target_minutes, 15);
    assert!(sun_b.re_entry_auto_selected);
}

#[tokio::test]
async fn bookmark_lookup_finds_latest_non_blank_for_same_course() {
    let (_tmp, pool, _data_dir) = setup_env().await;

    insert_done_session(&pool, "2026-12-14", "CEM/CT024", "Beer 2.15").await;
    insert_done_session(&pool, "2026-12-21", "CEM/CT024", "Beer 3.42").await;
    insert_done_session(&pool, "2026-12-22", "CAD/CAREER", "SOLIDWORKS Bracket Rev B").await;
    // More recent CEM/CT024 row with whitespace-only pointer must be ignored.
    insert_done_session(&pool, "2026-12-28", "CEM/CT024", "   ").await;

    let ctx = engine::get_today_context(&pool, d("2027-01-04"))
        .await
        .expect("mon jan 4");
    let bm = ctx.last_bookmark.expect("expected bookmark");
    assert_eq!(bm.date, "2026-12-21");
    assert_eq!(bm.course, "CEM/CT024");
    assert_eq!(bm.next_problem_pointer, "Beer 3.42");
}

#[tokio::test]
async fn lifecycle_guards_timer_draft_done_and_immutable_terminals() {
    let (_tmp, pool, data_dir) = setup_env().await;
    let today = d("2026-12-21");

    let _ = engine::get_today_context(&pool, today).await.unwrap();

    // start_session: PENDING -> IN_PROGRESS, idempotent on second call.
    let s1 = engine::start_session(&pool, today).await.unwrap();
    assert_eq!(s1.status, SessionStatus::InProgress);
    let s2 = engine::start_session(&pool, today).await.unwrap();
    assert_eq!(s2.status, SessionStatus::InProgress);

    // update_session_timer clamps negative values to 0.
    let t0 = engine::update_session_timer(&pool, today, -12)
        .await
        .unwrap();
    assert_eq!(t0.actual_minutes, 0);
    let t42 = engine::update_session_timer(&pool, today, 42)
        .await
        .unwrap();
    assert_eq!(t42.actual_minutes, 42);

    // save_session_draft rejects mismatched date.
    let bad_draft = SaveDraftPayload {
        date: "2026-12-20".to_string(),
        report_syntax: ReportSyntax::Latex,
        report_text: "bad".to_string(),
        next_problem_pointer: "p".to_string(),
    };
    assert!(engine::save_session_draft(&pool, today, &bad_draft)
        .await
        .is_err());

    // Valid draft succeeds.
    let good_draft = SaveDraftPayload {
        date: "2026-12-21".to_string(),
        report_syntax: ReportSyntax::Latex,
        report_text: "\\sigma = M y / I".to_string(),
        next_problem_pointer: "Hibbeler 6.18".to_string(),
    };
    let saved = engine::save_session_draft(&pool, today, &good_draft)
        .await
        .unwrap();
    assert_eq!(saved.report_syntax, ReportSyntax::Latex);
    assert_eq!(saved.next_problem_pointer, "Hibbeler 6.18");

    // mark_session_done rejects empty/whitespace pointer even with override.
    let empty_ptr = MarkDonePayload {
        date: "2026-12-21".to_string(),
        actual_minutes: 55,
        report_syntax: ReportSyntax::Latex,
        report_text: "notes".to_string(),
        next_problem_pointer: "   ".to_string(),
        manual_gate_override: true,
        override_reason: String::new(),
    };
    assert!(matches!(
        engine::mark_session_done(&pool, today, &empty_ptr).await,
        Err(AppError::Validation(_))
    ));

    // mark_session_done rejects wrong date even with override.
    let wrong_date = MarkDonePayload {
        date: "2026-12-22".to_string(),
        actual_minutes: 55,
        report_syntax: ReportSyntax::Latex,
        report_text: "notes".to_string(),
        next_problem_pointer: "Hibbeler 6.20".to_string(),
        manual_gate_override: true,
        override_reason: String::new(),
    };
    assert!(matches!(
        engine::mark_session_done(&pool, today, &wrong_date).await,
        Err(AppError::Validation(_))
    ));

    // mark_session_done without Feynman PASS and without override is rejected.
    let no_override = MarkDonePayload {
        date: "2026-12-21".to_string(),
        actual_minutes: 60,
        report_syntax: ReportSyntax::Typst,
        report_text: "sigma = (M y) / I".to_string(),
        next_problem_pointer: "Hibbeler 6.20".to_string(),
        manual_gate_override: false,
        override_reason: String::new(),
    };
    assert!(matches!(
        engine::mark_session_done(&pool, today, &no_override).await,
        Err(AppError::Validation(_))
    ));

    // Valid mark_session_done with explicit manual override transitions to DONE.
    let done_payload = MarkDonePayload {
        date: "2026-12-21".to_string(),
        actual_minutes: 60,
        report_syntax: ReportSyntax::Typst,
        report_text: "sigma = (M y) / I".to_string(),
        next_problem_pointer: "Hibbeler 6.20".to_string(),
        manual_gate_override: true,
        override_reason: String::new(),
    };
    let done = engine::mark_session_done(&pool, today, &done_payload)
        .await
        .unwrap();
    assert_eq!(done.status, SessionStatus::Done);
    assert_eq!(done.actual_minutes, 60);
    assert_eq!(done.bypass_used, 1);

    // Terminal DONE rejects every mutation.
    assert!(matches!(
        engine::set_session_mode(&pool, today, SessionMode::Floor).await,
        Err(AppError::ImmutableSession(_))
    ));
    assert!(matches!(
        engine::start_session(&pool, today).await,
        Err(AppError::ImmutableSession(_))
    ));
    assert!(matches!(
        engine::update_session_timer(&pool, today, 99).await,
        Err(AppError::ImmutableSession(_))
    ));
    assert!(matches!(
        engine::save_session_draft(&pool, today, &good_draft).await,
        Err(AppError::ImmutableSession(_))
    ));
    assert!(matches!(
        engine::mark_session_done(&pool, today, &done_payload).await,
        Err(AppError::ImmutableSession(_))
    ));
    let img_payload = SaveImagePayload {
        date: "2026-12-21".to_string(),
        filename: "diagram.png".to_string(),
        mime_type: "image/png".to_string(),
        data_base64: STANDARD.encode(b"\x89PNG\r\n\x1a\n"),
    };
    assert!(matches!(
        attachments::save_session_image(&pool, &data_dir, today, &img_payload).await,
        Err(AppError::ImmutableSession(_))
    ));

    // Verify SKIPPED is also immutable.
    let _ = engine::get_today_context(&pool, d("2026-12-22"))
        .await
        .unwrap();
    let _ = engine::get_today_context(&pool, d("2026-12-23"))
        .await
        .unwrap();
    // 2026-12-22 is now SKIPPED.
    assert!(matches!(
        engine::set_session_mode(&pool, d("2026-12-22"), SessionMode::Full).await,
        Err(AppError::ImmutableSession(_))
    ));
}

#[tokio::test]
async fn attachments_save_read_remove_and_path_traversal_rejection() {
    let (_tmp, pool, data_dir) = setup_env().await;
    let today = d("2026-12-21");
    let _ = engine::get_today_context(&pool, today).await.unwrap();

    // Minimal valid PNG bytes.
    let png_bytes = b"\x89PNG\r\n\x1a\nfake-png-content";
    let b64 = STANDARD.encode(png_bytes);

    // Reject path traversal filenames.
    for bad_name in ["../evil.png", "..\\evil.png", "sub/evil.png", "a..b.png"] {
        let res = attachments::save_session_image(
            &pool,
            &data_dir,
            today,
            &SaveImagePayload {
                date: "2026-12-21".to_string(),
                filename: bad_name.to_string(),
                mime_type: "image/png".to_string(),
                data_base64: b64.clone(),
            },
        )
        .await;
        assert!(res.is_err(), "expected rejection for filename {bad_name}");
    }

    // Reject unsupported mime type (SVG).
    assert!(attachments::save_session_image(
        &pool,
        &data_dir,
        today,
        &SaveImagePayload {
            date: "2026-12-21".to_string(),
            filename: "vec.svg".to_string(),
            mime_type: "image/svg+xml".to_string(),
            data_base64: STANDARD.encode(b"<svg/>"),
        },
    )
    .await
    .is_err());

    // Valid save (with data URL prefix accepted).
    let updated = attachments::save_session_image(
        &pool,
        &data_dir,
        today,
        &SaveImagePayload {
            date: "2026-12-21".to_string(),
            filename: "shear_diagram 1.png".to_string(),
            mime_type: "image/png".to_string(),
            data_base64: format!("data:image/png;base64,{b64}"),
        },
    )
    .await
    .expect("save valid png");
    assert_eq!(updated.attached_images.len(), 1);
    let img = &updated.attached_images[0];
    assert_eq!(img.filename, "shear_diagram_1.png");
    assert_eq!(img.mime_type, "image/png");
    assert_eq!(img.size_bytes, png_bytes.len() as u64);
    assert!(std::path::Path::new(&img.stored_path).exists());

    // Read data URL round-trips bytes.
    let data_url = attachments::read_attachment_data_url(&data_dir, &img.stored_path)
        .expect("read data url");
    assert_eq!(data_url, format!("data:image/png;base64,{b64}"));

    // Reject reading a file outside <app_data_dir>/attachments/.
    let outside_file = data_dir.join("secret.png");
    std::fs::write(&outside_file, png_bytes).unwrap();
    assert!(matches!(
        attachments::read_attachment_data_url(&data_dir, &outside_file.to_string_lossy()),
        Err(AppError::InvalidPath(_))
    ));
    assert!(matches!(
        attachments::read_attachment_data_url(&data_dir, "../../etc/passwd"),
        Err(AppError::InvalidPath(_))
    ));

    // Reject removing a path outside attachments root.
    assert!(matches!(
        attachments::remove_session_image(
            &pool,
            &data_dir,
            today,
            &RemoveImagePayload {
                date: "2026-12-21".to_string(),
                stored_path: outside_file.to_string_lossy().to_string(),
            },
        )
        .await,
        Err(AppError::InvalidPath(_))
    ));

    // Valid removal deletes DB entry and file on disk.
    let after_rm = attachments::remove_session_image(
        &pool,
        &data_dir,
        today,
        &RemoveImagePayload {
            date: "2026-12-21".to_string(),
            stored_path: img.stored_path.clone(),
        },
    )
    .await
    .expect("remove valid image");
    assert!(after_rm.attached_images.is_empty());
    assert!(!std::path::Path::new(&img.stored_path).exists());
}

#[tokio::test]
async fn schedule_update_and_validation() {
    let (_tmp, pool, _data_dir) = setup_env().await;

    // Invalid weekday rejected.
    assert!(db::update_weekly_schedule(
        &pool,
        &[ScheduleEntry {
            weekday: 8,
            course_code: "BAD".to_string(),
            course_label: "Bad".to_string(),
        }],
    )
    .await
    .is_err());

    // Duplicate weekday rejected.
    assert!(db::update_weekly_schedule(
        &pool,
        &[
            ScheduleEntry {
                weekday: 1,
                course_code: "A".to_string(),
                course_label: "Label A".to_string(),
            },
            ScheduleEntry {
                weekday: 1,
                course_code: "B".to_string(),
                course_label: "Label B".to_string(),
            },
        ],
    )
    .await
    .is_err());

    // Blank course_code rejected.
    assert!(db::update_weekly_schedule(
        &pool,
        &[ScheduleEntry {
            weekday: 1,
            course_code: "   ".to_string(),
            course_label: "Valid".to_string(),
        }],
    )
    .await
    .is_err());

    // Valid update persists and returns full sorted schedule.
    let updated = db::update_weekly_schedule(
        &pool,
        &[ScheduleEntry {
            weekday: 2,
            course_code: "CAD/SOLID".to_string(),
            course_label: "SOLIDWORKS Assemblies".to_string(),
        }],
    )
    .await
    .expect("valid schedule update");
    assert_eq!(updated.len(), 7);
    assert_eq!(updated[1].course_code, "CAD/SOLID");
    assert_eq!(updated[1].course_label, "SOLIDWORKS Assemblies");
}

#[tokio::test]
async fn exports_json_and_markdown() {
    let (_tmp, pool, data_dir) = setup_env().await;
    insert_done_session(&pool, "2026-12-21", "CEM/CT024", "Beer Ch.4 Eq.4.1").await;

    let json_res = export::export_sessions_json(&pool, &data_dir)
        .await
        .expect("export json");
    assert_eq!(json_res.format, ExportFormat::Json);
    assert_eq!(json_res.session_count, 1);
    let json_content = std::fs::read_to_string(&json_res.file_path).expect("read json export");
    let parsed: serde_json::Value = serde_json::from_str(&json_content).expect("parse json");
    assert_eq!(parsed["session_count"], 1);
    assert_eq!(parsed["sessions"][0]["date"], "2026-12-21");
    assert_eq!(parsed["sessions"][0]["status"], "DONE");
    assert_eq!(parsed["sessions"][0]["ai_verdict"], "NOT_RUN");

    let md_res = export::export_sessions_markdown(&pool, &data_dir)
        .await
        .expect("export md");
    assert_eq!(md_res.format, ExportFormat::Markdown);
    assert_eq!(md_res.session_count, 1);
    let md_content = std::fs::read_to_string(&md_res.file_path).expect("read md export");
    assert!(md_content.contains("2026-12-21"));
    assert!(md_content.contains("CEM/CT024"));
    assert!(md_content.contains("Beer Ch.4 Eq.4.1"));
}

#[test]
fn migration_sql_normalizes_crlf_to_lf() {
    let normalized = ufpi_study_tracker_lib::normalize_migration_sql("CREATE TABLE a;\r\nINSERT INTO a;\r\n");
    assert_eq!(normalized, "CREATE TABLE a;\nINSERT INTO a;\n");
    assert!(!normalized.contains('\r'));

    for sql in [
        db::MIGRATION_001_SQL,
        db::MIGRATION_002_SQL,
        db::MIGRATION_003_SQL,
        db::MIGRATION_004_SQL,
    ] {
        let canonical = ufpi_study_tracker_lib::normalize_migration_sql(sql);
        assert!(!canonical.contains('\r'), "normalized SQL must not contain CR");
    }
}

#[tokio::test]
async fn january_start_rest_and_light_review_preserve_existing_sessions() {
    let (_tmp, pool, _) = setup_env().await;
    for (day, exempt, mode) in [
        ("2027-01-03", true, SessionMode::Full),
        ("2027-01-04", false, SessionMode::Full),
        ("2027-01-05", false, SessionMode::ReEntry),
        ("2027-01-09", true, SessionMode::ReEntry),
        ("2027-01-10", true, SessionMode::Floor),
        ("2027-03-08", false, SessionMode::Floor),
    ] {
        let ctx = engine::get_today_context(&pool, d(day)).await.unwrap();
        assert_eq!(ctx.deadline_exempt(), exempt, "{day}");
        assert_eq!(ctx.session.mode, mode, "{day}");
        if day == "2027-01-05" {
            assert_eq!(ctx.session.course, "CEM/CT024");
            assert!(ctx.scheduled_label.contains("reforço"));
        }
    }
}

#[tokio::test]
async fn existing_weekdays_survive_upgrade_and_explicit_schedule_save() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("legacy.db");
    let pool = sqlx::SqlitePool::connect(&format!("sqlite:{}?mode=rwc", path.display())).await.unwrap();
    sqlx::raw_sql(db::MIGRATION_002_SQL).execute(&pool).await.unwrap();
    pool.close().await;
    let pool = db::init_pool(&path).await.unwrap();
    let mut schedule = db::get_weekly_schedule(&pool).await.unwrap();
    assert_eq!(schedule[1].course_code, "CAD/CAREER");
    insert_done_session(&pool, "2026-12-22", "CAD/CAREER", "Bracket").await;
    schedule[1].course_code = "CEM/CT024".into();
    schedule[1].course_label = "Reforço".into();
    schedule[3].course_label = "Custom Thursday".into();
    db::update_weekly_schedule(&pool, &schedule).await.unwrap();
    pool.close().await;
    let pool = db::init_pool(&path).await.unwrap();
    let saved = db::get_weekly_schedule(&pool).await.unwrap();
    assert_eq!(saved[1].course_label, "Reforço");
    assert_eq!(saved[3].course_label, "Custom Thursday");
    let old = db::get_session_by_date(&pool, "2026-12-22").await.unwrap().unwrap();
    assert_eq!(old.course, "CAD/CAREER");
    assert_eq!(old.next_problem_pointer, "Bracket");
}
