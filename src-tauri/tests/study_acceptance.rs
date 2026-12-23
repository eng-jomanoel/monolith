//! Stage 5 acceptance journey. No application data, live process enforcement or provider calls.
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::{NaiveDate, NaiveTime};
use ufpi_study_tracker_lib::{attachments, blocker, db, engine, export, feynman, models::*};

#[tokio::test]
async fn full_study_day_survives_restart_and_offline_completion_then_floor_day() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("config").join("study_tracker.db");
    let data = tmp.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    let day = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
    let pool = db::init_pool(&db_path).await.unwrap();
    let first = engine::get_today_context(&pool, day).await.unwrap();
    assert_eq!(first.session.mode, SessionMode::Full);
    assert_eq!(first.session.target_minutes, 90);
    assert!(first.last_bookmark.is_none());
    let warning = blocker::evaluate_blocker_tick(
        &pool,
        day,
        NaiveTime::from_hms_opt(19, 0, 0).unwrap(),
        false,
        Some(vec![]),
    )
    .await
    .unwrap();
    assert!(warning.dry_run && !warning.lock_active);
    assert_eq!(warning.phase, BlockerPhase::SoftWarning);
    engine::start_session(&pool, day).await.unwrap();
    let report = "Equilíbrio da viga. Vertical reactions sum to the applied load.";
    let pointer = "Beer 7.12";
    engine::save_session_draft(
        &pool,
        day,
        &SaveDraftPayload {
            date: day.to_string(),
            report_syntax: ReportSyntax::Plain,
            report_text: report.into(),
            next_problem_pointer: pointer.into(),
        },
    )
    .await
    .unwrap();
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let photo = attachments::save_session_image(
        &pool,
        &data,
        day,
        &SaveImagePayload {
            date: day.to_string(),
            filename: "beam.png".into(),
            mime_type: "image/png".into(),
            data_base64: png.into(),
        },
    )
    .await
    .unwrap();
    engine::update_session_timer(&pool, day, 60).await.unwrap();
    pool.close().await;

    let pool = db::init_pool(&db_path).await.unwrap();
    let restored = engine::get_today_context(&pool, day).await.unwrap().session;
    assert_eq!(restored.status, SessionStatus::InProgress);
    assert_eq!(restored.actual_minutes, 60);
    assert_eq!(restored.report_text, report);
    assert_eq!(restored.attached_images, photo.attached_images);
    assert_eq!(
        std::fs::read(&restored.attached_images[0].stored_path).unwrap(),
        STANDARD.decode(png).unwrap()
    );

    let cutoff = NaiveTime::from_hms_opt(20, 0, 0).unwrap();
    let locked = blocker::evaluate_blocker_tick(
        &pool,
        day,
        cutoff,
        false,
        Some(vec!["Discord.exe".into(), "Code.exe".into()]),
    )
    .await
    .unwrap();
    assert!(locked.dry_run && locked.lock_active && locked.blocked_actions_taken.is_empty());
    assert_eq!(locked.would_block_processes.len(), 1);
    assert!(locked.would_block_processes[0].eq_ignore_ascii_case("Discord.exe"));

    db::update_ai_provider_config(
        &pool,
        &AiProviderConfigInput {
            provider_kind: AiProviderKind::Ollama,
            endpoint_url: "http://127.0.0.1:11434".into(),
            model: "offline".into(),
            timeout_ms: 1000,
            api_key: None,
            clear_api_key: false,
            enabled: false,
        },
    )
    .await
    .unwrap();
    let gate = feynman::run_feynman_gate(
        &pool,
        &data,
        day,
        &FeynmanGateRunPayload {
            date: day.to_string(),
            report_syntax: ReportSyntax::Plain,
            report_text: report.into(),
            follow_up_answers: vec![],
        },
    )
    .await
    .unwrap();
    assert_eq!(gate.feedback.verdict, AiVerdict::Unavailable);
    assert!(!gate.feedback.follow_up_questions.is_empty());
    let mut done = MarkDonePayload {
        date: day.to_string(),
        report_syntax: ReportSyntax::Plain,
        actual_minutes: 90,
        report_text: report.into(),
        next_problem_pointer: pointer.into(),
        manual_gate_override: false,
        override_reason: String::new(),
    };
    assert!(engine::mark_session_done(&pool, day, &done).await.is_err());
    done.manual_gate_override = true;
    done.override_reason = "Checked units and equilibrium offline.".into();
    let completed = engine::mark_session_done(&pool, day, &done).await.unwrap();
    assert_eq!(completed.bypass_used, 1);
    assert_eq!(completed.deadline_triggered, 1);
    let unlocked = blocker::evaluate_blocker_tick(&pool, day, cutoff, false, Some(vec![]))
        .await
        .unwrap();
    assert_eq!(unlocked.phase, BlockerPhase::UnlockedDone);
    assert!(!unlocked.lock_active);

    let next = day.succ_opt().unwrap();
    let tomorrow = engine::get_today_context(&pool, next).await.unwrap();
    assert_eq!(tomorrow.session.actual_minutes, 0);
    assert_eq!(tomorrow.session.bypass_used, 0);
    assert_eq!(tomorrow.session.deadline_triggered, 0);
    assert!(tomorrow.session.attached_images.is_empty());
    engine::set_session_mode(&pool, next, SessionMode::Floor)
        .await
        .unwrap();
    engine::start_session(&pool, next).await.unwrap();
    done.date = next.to_string();
    done.report_text = "Worked one assembly mate example.".into();
    done.next_problem_pointer = "Assembly drawing".into();
    done.actual_minutes = 15;
    let short = engine::mark_session_done(&pool, next, &done).await.unwrap();
    assert_eq!(short.target_minutes, 15);
    assert_eq!(short.status, SessionStatus::Done);
    let archive = db::get_all_sessions_desc(&pool).await.unwrap();
    assert_eq!(archive.len(), 2);
    assert_eq!(archive[1].report_text, report);
    for result in [
        export::export_sessions_json(&pool, &data).await.unwrap(),
        export::export_sessions_markdown(&pool, &data)
            .await
            .unwrap(),
    ] {
        assert_eq!(result.session_count, 2);
        let text = std::fs::read_to_string(result.file_path).unwrap();
        assert!(text.contains(report) && text.contains(pointer) && text.contains("beam.png"));
    }
    let next_week = engine::get_today_context(&pool, day + chrono::Duration::days(7))
        .await
        .unwrap();
    assert_eq!(next_week.session.mode, SessionMode::ReEntry);
    assert_eq!(
        next_week.last_bookmark.unwrap().next_problem_pointer,
        pointer
    );
    assert!(next_week.session.report_text.is_empty());
}
