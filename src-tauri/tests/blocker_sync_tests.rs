use std::net::SocketAddr;
use std::path::Path;
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::{NaiveDate, NaiveTime};
use reqwest::StatusCode;
use serde_json::{json, Value};
use tempfile::TempDir;

use ufpi_study_tracker_lib::blocker;
use ufpi_study_tracker_lib::db;
use ufpi_study_tracker_lib::engine;
use ufpi_study_tracker_lib::lan_sync;
use ufpi_study_tracker_lib::models::{
    BlockerBypassPayload, BlockerConfigInput, BlockerPhase, LanSyncStatePayload, MarkDonePayload,
    ReportSyntax, SessionMode, SessionStatus, A36_REQUIRED_ALLOWLIST, EMERGENCY_BYPASS_PHRASE,
    LAN_ATTACHMENT_MAX_BYTES,
};

fn d(s: &str) -> NaiveDate {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").expect("valid test date")
}

fn t(s: &str) -> NaiveTime {
    NaiveTime::parse_from_str(s, "%H:%M").expect("valid test time")
}

fn bypass_payload(phrase: &str, reason: &str) -> BlockerBypassPayload {
    serde_json::from_value(json!({
        "confirmation_phrase": phrase,
        "reason": reason,
    }))
    .expect("deserialize BlockerBypassPayload")
}

fn blocker_config_input(soft: &str, deadline: &str, dry_run: bool) -> BlockerConfigInput {
    serde_json::from_value(json!({
        "enabled": true,
        "dry_run": dry_run,
        "soft_warning_time": soft,
        "deadline_time": deadline,
        "blocked_processes": ["Discord.exe", "Vesktop.exe", "Steam.exe", "EpicGamesLauncher.exe", "Spotify.exe"],
        "allowed_processes": ["ufpi-study-tracker.exe", "Code.exe", "SumatraPDF.exe", "Acrobat.exe", "calc.exe", "Calculator.exe", "obsidian.exe", "typst.exe"],
        "hosts_block_enabled": false,
        "blocked_domains": ["www.youtube.com", "youtube.com"]
    }))
    .expect("deserialize BlockerConfigInput")
}

async fn setup_env() -> (TempDir, sqlx::SqlitePool, std::path::PathBuf) {
    let tmp = TempDir::new().expect("create temp dir");
    let db_path = tmp.path().join("config").join("study_tracker.db");
    let app_data_dir = tmp.path().join("data");
    std::fs::create_dir_all(&app_data_dir).expect("create app_data_dir");
    let pool = db::init_pool(&db_path).await.expect("init pool");
    (tmp, pool, app_data_dir)
}

fn count_files_recursive(dir: &Path) -> usize {
    if !dir.exists() {
        return 0;
    }
    let mut count = 0;
    for entry in std::fs::read_dir(dir).expect("read_dir") {
        let entry = entry.expect("dir entry");
        let path = entry.path();
        if path.is_dir() {
            count += count_files_recursive(&path);
        } else if path.is_file() {
            count += 1;
        }
    }
    count
}

#[test]
fn hhmm_validator_and_contract_constants() {
    assert!(blocker::is_valid_hhmm("00:00"));
    assert!(blocker::is_valid_hhmm("19:00"));
    assert!(blocker::is_valid_hhmm("20:00"));
    assert!(blocker::is_valid_hhmm("23:59"));

    for bad in ["", "9:00", "24:00", "19:60", "19:0", "ab:cd", "19:00:00"] {
        assert!(!blocker::is_valid_hhmm(bad), "expected invalid HH:MM: {bad}");
    }

    assert!(EMERGENCY_BYPASS_PHRASE.chars().count() >= 30);
    assert_eq!(
        A36_REQUIRED_ALLOWLIST,
        ["emergency_calls", "phone_sms", "alarms", "camera_timelapse"]
    );
    assert_eq!(LAN_ATTACHMENT_MAX_BYTES, 10 * 1024 * 1024);

    let token = lan_sync::generate_pairing_token();
    assert!(!token.trim().is_empty());
    let payload_str =
        lan_sync::build_pairing_payload_json("192.168.1.50", 47360, &token, "Samsung Galaxy A36");
    let payload: Value = serde_json::from_str(&payload_str).expect("valid pairing JSON");
    assert!(payload_str.contains(&token));
    assert!(payload_str.contains("47360"));
    assert!(payload_str.contains("Samsung Galaxy A36"));
    assert!(payload.is_object());
}

#[tokio::test]
async fn blocker_dry_run_state_transitions_and_done_unlock() {
    let (_tmp, pool, _data_dir) = setup_env().await;
    let today = d("2026-12-21");
    let _ = engine::get_today_context(&pool, today).await.unwrap();

    // 18:59 PENDING -> IDLE, lock_active == false.
    let s_idle = blocker::evaluate_blocker_tick(&pool, today, t("18:59"), false, Some(vec![]))
        .await
        .expect("18:59 idle tick");
    assert_eq!(s_idle.phase, BlockerPhase::Idle);
    assert!(!s_idle.lock_active);
    assert!(s_idle.dry_run);
    assert!(s_idle.would_block_processes.is_empty());
    assert!(s_idle.blocked_actions_taken.is_empty());

    // 19:00 PENDING -> SOFT_WARNING, lock_active == false.
    let s_warn = blocker::evaluate_blocker_tick(&pool, today, t("19:00"), false, Some(vec![]))
        .await
        .expect("19:00 warning tick");
    assert_eq!(s_warn.phase, BlockerPhase::SoftWarning);
    assert!(!s_warn.lock_active);

    // 20:00 PENDING with dry_run: true -> HARD_CUTOFF, lock_active == true,
    // sessions.deadline_triggered == 1, only Discord.exe & Steam.exe in would_block_processes.
    let running = vec![
        "Discord.exe".to_string(),
        "Steam.exe".to_string(),
        "ufpi-study-tracker.exe".to_string(),
        "Code.exe".to_string(),
        "calc.exe".to_string(),
    ];
    let s_cutoff =
        blocker::evaluate_blocker_tick(&pool, today, t("20:00"), false, Some(running.clone()))
            .await
            .expect("20:00 cutoff tick (PENDING)");
    assert_eq!(s_cutoff.phase, BlockerPhase::HardCutoff);
    assert!(s_cutoff.lock_active);
    assert!(s_cutoff.dry_run);
    assert!(s_cutoff.deadline_triggered);
    assert!(s_cutoff.blocked_actions_taken.is_empty());
    assert_eq!(s_cutoff.would_block_processes.len(), 2);
    assert!(s_cutoff
        .would_block_processes
        .iter()
        .any(|p| p.eq_ignore_ascii_case("Discord.exe")));
    assert!(s_cutoff
        .would_block_processes
        .iter()
        .any(|p| p.eq_ignore_ascii_case("Steam.exe")));
    for protected in ["ufpi-study-tracker.exe", "Code.exe", "calc.exe"] {
        assert!(
            !s_cutoff
                .would_block_processes
                .iter()
                .any(|p| p.eq_ignore_ascii_case(protected)),
            "protected app {protected} must never be blocked"
        );
    }

    let persisted = db::get_session_by_date(&pool, "2026-12-21")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(persisted.deadline_triggered, 1);

    // 20:05 IN_PROGRESS still stays HARD_CUTOFF.
    let _ = engine::start_session(&pool, today).await.unwrap();
    let s_in_prog = blocker::evaluate_blocker_tick(&pool, today, t("20:05"), false, Some(running))
        .await
        .expect("20:05 cutoff tick (IN_PROGRESS)");
    assert_eq!(s_in_prog.phase, BlockerPhase::HardCutoff);
    assert!(s_in_prog.lock_active);
    assert!(s_in_prog.blocked_actions_taken.is_empty());

    // Saturday is_buffer_off = true -> OFF_DAY, lock_active == false.
    let (_tmp_sat, pool_sat, _sat_dir) = setup_env().await;
    let sat = d("2026-12-26");
    let _ = engine::get_today_context(&pool_sat, sat).await.unwrap();
    let s_off = blocker::evaluate_blocker_tick(&pool_sat, sat, t("20:30"), true, Some(vec![]))
        .await
        .expect("saturday off-day tick");
    assert_eq!(s_off.phase, BlockerPhase::OffDay);
    assert!(!s_off.lock_active);

    // DONE automatic unlock at 20:30 -> UNLOCKED_DONE, lock_active == false, deadline_triggered preserved.
    let done = engine::mark_session_done(
        &pool,
        today,
        &MarkDonePayload {
            date: "2026-12-21".to_string(),
            actual_minutes: 90,
            report_syntax: ReportSyntax::Typst,
            report_text: "Completed bending stress derivation and equilibrium checks.".to_string(),
            next_problem_pointer: "Hibbeler 6.32".to_string(),
            manual_gate_override: true,
            override_reason: "Verification test completion".to_string(),
        },
    )
    .await
    .expect("mark session done");
    assert_eq!(done.status, SessionStatus::Done);

    let s_done = blocker::evaluate_blocker_tick(&pool, today, t("20:30"), false, Some(vec![]))
        .await
        .expect("20:30 unlocked done tick");
    assert_eq!(s_done.phase, BlockerPhase::UnlockedDone);
    assert!(!s_done.lock_active);
    assert!(s_done.deadline_triggered);
}

#[tokio::test]
async fn emergency_bypass_validation_audit_log_and_unlock() {
    let (_tmp, pool, _data_dir) = setup_env().await;
    let today = d("2026-12-21");
    let _ = engine::get_today_context(&pool, today).await.unwrap();

    // Short phrase (< 30 chars) rejected.
    let short_res =
        blocker::record_emergency_bypass(&pool, today, &bypass_payload("bypass now", "urgent"))
            .await;
    assert!(short_res.is_err(), "short bypass phrase must be rejected");

    // Wrong >= 30 char phrase rejected.
    let wrong_long = "I would like to bypass the distraction blocker right now please";
    assert!(wrong_long.chars().count() >= 30);
    let wrong_res =
        blocker::record_emergency_bypass(&pool, today, &bypass_payload(wrong_long, "urgent")).await;
    assert!(wrong_res.is_err(), "wrong >= 30 char phrase must be rejected");

    assert!(!db::has_blocker_bypass_for_date(&pool, "2026-12-21")
        .await
        .unwrap());
    assert!(db::get_blocker_bypass_audit_log(&pool)
        .await
        .unwrap()
        .is_empty());

    // Exact phrase succeeds and logs audit row + sessions.bypass_used = 1.
    let ok_res = blocker::record_emergency_bypass(
        &pool,
        today,
        &bypass_payload(EMERGENCY_BYPASS_PHRASE, "Family emergency call"),
    )
    .await
    .expect("exact emergency bypass phrase must succeed");

    assert_eq!(ok_res.session.bypass_used, 1);
    assert_eq!(ok_res.blocker_status.phase, BlockerPhase::Bypassed);
    assert!(!ok_res.blocker_status.lock_active);
    assert_eq!(ok_res.audit_entry.date, "2026-12-21");
    assert_eq!(ok_res.audit_entry.confirmation_phrase, EMERGENCY_BYPASS_PHRASE);
    assert_eq!(ok_res.audit_entry.reason, "Family emergency call");
    assert!(!ok_res.audit_entry.created_at.trim().is_empty());

    let persisted = db::get_session_by_date(&pool, "2026-12-21")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(persisted.bypass_used, 1);

    let audit_log = db::get_blocker_bypass_audit_log(&pool).await.unwrap();
    assert_eq!(audit_log.len(), 1);
    assert_eq!(audit_log[0].date, "2026-12-21");
    assert_eq!(audit_log[0].confirmation_phrase, EMERGENCY_BYPASS_PHRASE);
    assert_eq!(audit_log[0].reason, "Family emergency call");

    // Subsequent evaluate_blocker_tick at 20:30 returns BYPASSED, lock_active == false.
    let after = blocker::evaluate_blocker_tick(
        &pool,
        today,
        t("20:30"),
        false,
        Some(vec!["Discord.exe".to_string()]),
    )
    .await
    .expect("20:30 bypassed tick");
    assert_eq!(after.phase, BlockerPhase::Bypassed);
    assert!(!after.lock_active);
}

#[tokio::test]
async fn lan_sync_server_auth_state_heartbeat_attachments_and_shutdown() {
    let (_tmp, pool, app_data_dir) = setup_env().await;
    let today = d("2026-12-21");
    let _ = engine::get_today_context(&pool, today).await.unwrap();

    let token = "test-pairing-token-a36-1234567890".to_string();
    let date_override = Arc::new(Mutex::new(Some(today)));
    let bind_addr: SocketAddr = "127.0.0.1:0".parse().unwrap();

    let handle = lan_sync::start_lan_sync_server(
        pool.clone(),
        app_data_dir.clone(),
        bind_addr,
        token.clone(),
        Arc::clone(&date_override),
    )
    .await
    .expect("start lan sync server");

    let addr = handle.bound_addr();
    assert_eq!(handle.pairing_token(), token);
    let base_url = format!("http://{addr}");
    let client = reqwest::Client::new();

    // 1. Missing token and wrong token -> 401 Unauthorized on all 3 endpoints.
    for (method, path) in [
        ("GET", "/sync/state"),
        ("POST", "/sync/attachment"),
        ("POST", "/sync/heartbeat"),
    ] {
        let req_missing = match method {
            "GET" => client.get(format!("{base_url}{path}")),
            _ => client.post(format!("{base_url}{path}")).json(&json!({})),
        };
        let resp_missing = req_missing.send().await.expect("missing token request");
        assert_eq!(
            resp_missing.status(),
            StatusCode::UNAUTHORIZED,
            "missing token must return 401 for {method} {path}"
        );

        let req_wrong = match method {
            "GET" => client.get(format!("{base_url}{path}")),
            _ => client.post(format!("{base_url}{path}")).json(&json!({})),
        };
        let resp_wrong = req_wrong
            .header("X-Pairing-Token", "wrong-token")
            .send()
            .await
            .expect("wrong token request");
        assert_eq!(
            resp_wrong.status(),
            StatusCode::UNAUTHORIZED,
            "wrong token must return 401 for {method} {path}"
        );
    }

    // 2. GET /sync/state with valid Authorization: Bearer and X-Pairing-Token.
    // Force HARD_CUTOFF while PENDING by setting deadline_time = "00:00".
    db::update_blocker_config(&pool, &blocker_config_input("00:00", "00:00", true))
        .await
        .expect("set 00:00 deadline for deterministic HARD_CUTOFF");

    let state_bearer: LanSyncStatePayload = client
        .get(format!("{base_url}/sync/state"))
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
        .expect("GET /sync/state bearer")
        .error_for_status()
        .expect("200 OK bearer")
        .json()
        .await
        .expect("parse LanSyncStatePayload");

    assert_eq!(state_bearer.date, "2026-12-21");
    assert_eq!(state_bearer.course, "CEM/CT024");
    assert_eq!(state_bearer.mode, SessionMode::Full);
    assert_eq!(state_bearer.status, SessionStatus::Pending);
    assert_eq!(state_bearer.deadline_time, "00:00");
    assert_eq!(state_bearer.soft_warning_time, "00:00");
    assert!(
        state_bearer.lock_active,
        "lock_active must be true during HARD_CUTOFF"
    );
    assert_eq!(state_bearer.allowlist, A36_REQUIRED_ALLOWLIST);
    assert_eq!(state_bearer.device_target, "Samsung Galaxy A36");
    assert_eq!(
        state_bearer.offline_fallback_policy,
        "enforce_last_synced_deadline_time"
    );
    assert!(!state_bearer.synced_at.trim().is_empty());

    // Restore default times and transition to IN_PROGRESS -> lock_active == true via X-Pairing-Token.
    db::update_blocker_config(&pool, &blocker_config_input("19:00", "20:00", true))
        .await
        .unwrap();
    let _ = engine::start_session(&pool, today).await.unwrap();

    let state_header: LanSyncStatePayload = client
        .get(format!("{base_url}/sync/state"))
        .header("X-Pairing-Token", &token)
        .send()
        .await
        .expect("GET /sync/state header")
        .error_for_status()
        .expect("200 OK header")
        .json()
        .await
        .expect("parse LanSyncStatePayload");
    assert_eq!(state_header.status, SessionStatus::InProgress);
    assert!(
        state_header.lock_active,
        "lock_active must be true when IN_PROGRESS"
    );
    assert_eq!(state_header.deadline_time, "20:00");
    assert_eq!(state_header.soft_warning_time, "19:00");

    // 3. POST /sync/heartbeat updates last_heartbeat_at and last_client_ip in SQLite.
    let hb_resp = client
        .post(format!("{base_url}/sync/heartbeat"))
        .header("Authorization", format!("Bearer {token}"))
        .json(&json!({ "device_name": "Samsung Galaxy A36" }))
        .send()
        .await
        .expect("POST /sync/heartbeat");
    assert_eq!(hb_resp.status(), StatusCode::OK);
    let hb_json: Value = hb_resp.json().await.unwrap();
    assert_eq!(hb_json["ok"], true);
    let cfg = db::get_lan_sync_config(&pool).await.unwrap();
    assert!(!cfg.last_heartbeat_at.trim().is_empty());
    assert!(!cfg.last_client_ip.trim().is_empty());

    // 4. POST /sync/attachment rejects traversal (400), image/gif (400), and > 10 MiB (413) with 0 files written.
    let png_bytes = b"\x89PNG\r\n\x1a\nlan-sync-sample";
    let png_b64 = STANDARD.encode(png_bytes);
    let attachments_dir = app_data_dir.join("attachments");

    let trav_resp = client
        .post(format!("{base_url}/sync/attachment"))
        .header("X-Pairing-Token", &token)
        .json(&json!({
            "date": "2026-12-21",
            "filename": "../escape.png",
            "mime_type": "image/png",
            "data_base64": png_b64,
        }))
        .send()
        .await
        .expect("traversal attachment request");
    assert_eq!(trav_resp.status(), StatusCode::BAD_REQUEST);

    let gif_resp = client
        .post(format!("{base_url}/sync/attachment"))
        .header("X-Pairing-Token", &token)
        .json(&json!({
            "date": "2026-12-21",
            "filename": "anim.gif",
            "mime_type": "image/gif",
            "data_base64": STANDARD.encode(b"GIF89a"),
        }))
        .send()
        .await
        .expect("gif attachment request");
    assert_eq!(gif_resp.status(), StatusCode::BAD_REQUEST);

    let oversized = vec![0x42u8; LAN_ATTACHMENT_MAX_BYTES + 1];
    let oversized_resp = client
        .post(format!("{base_url}/sync/attachment"))
        .header("X-Pairing-Token", &token)
        .json(&json!({
            "date": "2026-12-21",
            "filename": "huge.png",
            "mime_type": "image/png",
            "data_base64": STANDARD.encode(oversized),
        }))
        .send()
        .await
        .expect("oversized attachment request");
    assert_eq!(oversized_resp.status(), StatusCode::PAYLOAD_TOO_LARGE);

    assert_eq!(
        count_files_recursive(&attachments_dir),
        0,
        "rejected attachments must write zero files on disk"
    );
    assert!(
        db::get_lan_inbox_items(&pool).await.unwrap().is_empty(),
        "rejected attachments must insert zero rows in lan_sync_inbox"
    );

    // 5. Valid PNG upload -> 201 Created, saved under attachments/<date>/, registered on session & lan_sync_inbox.
    let ok_attach = client
        .post(format!("{base_url}/sync/attachment"))
        .header("Authorization", format!("Bearer {token}"))
        .json(&json!({
            "date": "2026-12-21",
            "filename": "fbd_photo.png",
            "mime_type": "image/png",
            "data_base64": png_b64,
            "source_device": "Samsung Galaxy A36",
        }))
        .send()
        .await
        .expect("valid png attachment request");
    assert_eq!(ok_attach.status(), StatusCode::CREATED);
    let attach_json: Value = ok_attach.json().await.unwrap();
    assert_eq!(attach_json["ok"], true);
    assert_eq!(attach_json["session_date"], "2026-12-21");
    assert_eq!(attach_json["total_attachments"], 1);

    let inbox = db::get_lan_inbox_items(&pool).await.unwrap();
    assert_eq!(inbox.len(), 1);
    assert_eq!(inbox[0].date, "2026-12-21");
    assert_eq!(inbox[0].filename, "fbd_photo.png");
    assert_eq!(inbox[0].mime_type, "image/png");
    assert_eq!(inbox[0].size_bytes as u64, png_bytes.len() as u64);
    assert_eq!(inbox[0].source_device, "Samsung Galaxy A36");
    let stored_path = Path::new(&inbox[0].stored_path);
    assert!(stored_path.exists());
    let canonical_stored =
        std::fs::canonicalize(stored_path).expect("canonicalize stored attachment path");
    let canonical_expected_dir =
        std::fs::canonicalize(app_data_dir.join("attachments").join("2026-12-21"))
            .expect("canonicalize expected attachment dir");
    assert!(canonical_stored.starts_with(&canonical_expected_dir));

    let session_after_attach = db::get_session_by_date(&pool, "2026-12-21")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(session_after_attach.attached_images.len(), 1);
    assert_eq!(
        session_after_attach.attached_images[0].stored_path,
        inbox[0].stored_path
    );

    // A desktop image and a camera upload can arrive while a draft is open.
    let draft = ufpi_study_tracker_lib::models::SaveDraftPayload {
        date: today.to_string(), report_syntax: ReportSyntax::Plain,
        report_text: "Beam equilibrium".into(), next_problem_pointer: "Section 4".into(),
    };
    engine::save_session_draft(&pool, today, &draft).await.unwrap();
    let local = ufpi_study_tracker_lib::models::SaveImagePayload {
        date: today.to_string(), filename: "local.png".into(),
        mime_type: "image/png".into(), data_base64: png_b64.clone(),
    };
    let upload = || client.post(format!("{base_url}/sync/attachment"))
        .header("X-Pairing-Token", &token)
        .json(&json!({"date": today.to_string(), "filename": "phone.png",
            "mime_type": "image/png", "data_base64": png_b64})).send();
    let (desktop, phone) = tokio::join!(
        ufpi_study_tracker_lib::attachments::save_session_image(&pool, &app_data_dir, today, &local),
        upload(),
    );
    desktop.unwrap();
    assert_eq!(phone.unwrap().status(), StatusCode::CREATED);
    let merged = engine::get_today_context(&pool, today).await.unwrap().session;
    assert_eq!(merged.attached_images.len(), 3);
    assert_eq!(merged.report_text, draft.report_text);
    assert_eq!(merged.next_problem_pointer, draft.next_problem_pointer);
    let inbox = db::get_lan_inbox_items(&pool).await.unwrap();
    assert_eq!(inbox.len(), 2);
    assert_eq!(inbox[0].filename, "phone.png");

    // Failed inbox writes cannot leave a phantom photo or a duplicate on retry.
    sqlx::query("CREATE TRIGGER fail_inbox BEFORE INSERT ON lan_sync_inbox
                 BEGIN SELECT RAISE(ABORT, 'test failure'); END")
        .execute(&pool).await.unwrap();
    assert_eq!(upload().await.unwrap().status(), StatusCode::INTERNAL_SERVER_ERROR);
    let after = engine::get_today_context(&pool, today).await.unwrap().session;
    assert_eq!(after.attached_images, merged.attached_images);
    assert_eq!(count_files_recursive(&canonical_expected_dir), 3);

    // The companion needs an explicit exception, even after the deadline.
    blocker::record_emergency_bypass(
        &pool, today, &bypass_payload(EMERGENCY_BYPASS_PHRASE, "test"),
    ).await.unwrap();
    let exempt: LanSyncStatePayload = client
        .get(format!("{base_url}/sync/state"))
        .header("X-Pairing-Token", &token)
        .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
    assert!(!exempt.lock_active);
    assert_eq!(exempt.lock_exemption.as_deref(), Some("BYPASSED"));

    // 6. Mark session DONE -> GET /sync/state returns lock_active == false.
    let _ = engine::mark_session_done(
        &pool,
        today,
        &MarkDonePayload {
            date: "2026-12-21".to_string(),
            actual_minutes: 90,
            report_syntax: ReportSyntax::Typst,
            report_text: "Completed session for LAN sync state check.".to_string(),
            next_problem_pointer: "Beer 7.12".to_string(),
            manual_gate_override: true,
            override_reason: "LAN sync state test".to_string(),
        },
    )
    .await
    .unwrap();

    let state_done: LanSyncStatePayload = client
        .get(format!("{base_url}/sync/state"))
        .header("X-Pairing-Token", &token)
        .send()
        .await
        .expect("GET /sync/state DONE")
        .error_for_status()
        .expect("200 OK DONE")
        .json()
        .await
        .expect("parse DONE LanSyncStatePayload");
    assert_eq!(state_done.status, SessionStatus::Done);
    assert!(state_done.lock_exemption.is_none());
    assert!(
        !state_done.lock_active,
        "lock_active must be false when DONE"
    );

    // 7. Clean shutdown.
    handle.shutdown().await;
    assert!(
        client
            .get(format!("{base_url}/sync/state"))
            .header("X-Pairing-Token", &token)
            .send()
            .await
            .is_err(),
        "server must stop accepting connections after shutdown"
    );
}

#[tokio::test]
async fn earned_saturday_stays_off_after_cutoff() {
    let (_tmp, pool, _) = setup_env().await;
    for day in 21..=25 {
        let today = d(&format!("2026-12-{day}"));
        engine::get_today_context(&pool, today).await.unwrap();
        sqlx::query("UPDATE sessions SET status = 'DONE' WHERE date = ?1")
            .bind(today.to_string()).execute(&pool).await.unwrap();
    }
    let status = blocker::evaluate_current_day(&pool, d("2026-12-26"), t("20:01")).await.unwrap();
    assert_eq!(status.phase, BlockerPhase::OffDay);
    assert!(!status.lock_active);
    assert!(!status.deadline_triggered);
}

#[tokio::test]
async fn restart_preserves_minutes_settings_and_only_todays_bypass() {
    let (tmp, pool, _) = setup_env().await;
    let today = d("2026-12-21");
    let config = blocker_config_input("17:00", "18:00", true);
    blocker::update_config(&pool, &config).await.unwrap();
    engine::get_today_context(&pool, today).await.unwrap();
    engine::start_session(&pool, today).await.unwrap();
    engine::update_session_timer(&pool, today, 12).await.unwrap();
    engine::update_session_timer(&pool, today, 10).await.unwrap();
    let cutoff = blocker::evaluate_blocker_tick(&pool, today, t("18:01"), false, Some(vec![]))
        .await.unwrap();
    assert!(cutoff.lock_active);
    pool.close().await;

    let path = tmp.path().join("config").join("study_tracker.db");
    let pool = db::init_pool(&path).await.unwrap();
    let restored = engine::get_today_context(&pool, today).await.unwrap().session;
    assert_eq!(restored.actual_minutes, 12);
    assert_eq!(restored.deadline_triggered, 1);
    let cutoff = blocker::evaluate_blocker_tick(&pool, today, t("18:02"), false, Some(vec![]))
        .await.unwrap();
    assert!(cutoff.lock_active && cutoff.dry_run);
    blocker::record_emergency_bypass(
        &pool, today, &bypass_payload(EMERGENCY_BYPASS_PHRASE, "urgent"),
    ).await.unwrap();
    pool.close().await;

    let pool = db::init_pool(&path).await.unwrap();
    let unlocked = blocker::evaluate_current_day(&pool, today, t("18:05")).await.unwrap();
    assert_eq!(unlocked.phase, BlockerPhase::Bypassed);
    assert!(!unlocked.lock_active);
    let tomorrow = d("2026-12-22");
    let warning = blocker::evaluate_current_day(&pool, tomorrow, t("17:05")).await.unwrap();
    assert_eq!(warning.phase, BlockerPhase::SoftWarning);
    assert!(!warning.bypass_used);
    let locked = blocker::evaluate_blocker_tick(&pool, tomorrow, t("18:00"), false, Some(vec![]))
        .await.unwrap();
    assert_eq!(locked.phase, BlockerPhase::HardCutoff);
    assert!(locked.lock_active);
}

#[tokio::test]
async fn failed_audit_rolls_back_bypass_flag() {
    let (_tmp, pool, _) = setup_env().await;
    let day = d("2026-12-21");
    engine::get_today_context(&pool, day).await.unwrap();
    sqlx::query("CREATE TRIGGER audit_failure BEFORE INSERT ON blocker_bypass_audit
                 BEGIN SELECT RAISE(ABORT, 'test failure'); END")
        .execute(&pool).await.unwrap();
    let result = blocker::record_emergency_bypass(
        &pool, day, &bypass_payload(EMERGENCY_BYPASS_PHRASE, "urgent"),
    ).await;
    assert!(result.is_err());
    let session = engine::get_today_context(&pool, day).await.unwrap().session;
    assert_eq!(session.bypass_used, 0);
    assert!(!db::has_blocker_bypass_for_date(&pool, &day.to_string()).await.unwrap());
}

#[tokio::test]
async fn simultaneous_resume_and_poll_open_one_session() {
    let (_tmp, pool, _) = setup_env().await;
    let day = d("2026-12-22");
    let (a, b) = tokio::join!(
        engine::get_today_context(&pool, day),
        blocker::evaluate_current_day(&pool, day, t("10:00")),
    );
    assert_eq!(a.unwrap().session.date, b.unwrap().date);
    assert_eq!(db::get_all_sessions_desc(&pool).await.unwrap().len(), 1);
}
