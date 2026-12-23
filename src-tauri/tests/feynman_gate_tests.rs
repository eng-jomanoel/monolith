use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::NaiveDate;
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use ufpi_study_tracker_lib::attachments;
use ufpi_study_tracker_lib::db;
use ufpi_study_tracker_lib::engine;
use ufpi_study_tracker_lib::feynman;
use ufpi_study_tracker_lib::models::{
    AiProviderConfigInput, AiVerdict, AppError, AttachedImage, FeynmanGateFeedback,
    FeynmanGateRunPayload, FollowUpAnswer, MarkDonePayload, ReportSyntax, SaveImagePayload,
    SessionMode, SessionStatus,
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

fn provider_input(
    provider_kind: &str,
    endpoint_url: &str,
    model: &str,
    timeout_ms: i64,
) -> AiProviderConfigInput {
    serde_json::from_value(json!({
        "provider_kind": provider_kind,
        "endpoint_url": endpoint_url,
        "model": model,
        "timeout_ms": timeout_ms,
        "enabled": true
    }))
    .expect("deserialize AiProviderConfigInput")
}

async fn read_http_request(socket: &mut TcpStream) -> String {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    let header_end = loop {
        let n = socket.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            return String::from_utf8_lossy(&buf).into_owned();
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };

    let headers_str = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let content_length = headers_str
        .lines()
        .find_map(|line| {
            let lower = line.to_ascii_lowercase();
            lower
                .strip_prefix("content-length:")
                .and_then(|v| v.trim().parse::<usize>().ok())
        })
        .unwrap_or(0);

    while buf.len() < header_end + content_length {
        let n = socket.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }

    String::from_utf8_lossy(&buf).into_owned()
}

async fn spawn_ollama_mock(
    rubrics: Vec<Value>,
    delay: Duration,
) -> (String, Arc<AtomicUsize>, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock ollama listener");
    let addr = listener.local_addr().expect("mock local_addr");
    let base_url = format!("http://{addr}");

    let hit_count = Arc::new(AtomicUsize::new(0));
    let captured_requests = Arc::new(Mutex::new(Vec::new()));
    let hits_clone = Arc::clone(&hit_count);
    let reqs_clone = Arc::clone(&captured_requests);

    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let idx = hits_clone.fetch_add(1, Ordering::SeqCst);
            let rubric = rubrics
                .get(idx)
                .or_else(|| rubrics.last())
                .cloned()
                .unwrap_or_else(|| json!({}));
            let reqs = Arc::clone(&reqs_clone);

            tokio::spawn(async move {
                let raw_req = read_http_request(&mut socket).await;
                if let Ok(mut guard) = reqs.lock() {
                    guard.push(raw_req);
                }

                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }

                let body = json!({
                    "model": "qwen2.5:7b-instruct",
                    "created_at": "2026-12-21T12:00:00Z",
                    "message": {
                        "role": "assistant",
                        "content": serde_json::to_string(&rubric).expect("serialize rubric"),
                    },
                    "done": true,
                })
                .to_string();

                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });

    (base_url, hit_count, captured_requests)
}

#[test]
fn rubric_parser_valid_fenced_invalid_verdict_and_malformed() {
    let valid_raw = r#"{
        "verdict": "PASS",
        "summary": "Clear explanation of shear-moment coupling.",
        "missing_points": [],
        "follow_up_questions": [],
        "syntax_notes": ["Minor spacing typo in equation."],
        "ig_draft_line": "CEM/CT024: derived V-M sign convention."
    }"#;
    let parsed = feynman::parse_rubric_response(valid_raw).expect("valid rubric JSON");
    assert_eq!(parsed.verdict, AiVerdict::Pass);
    assert_eq!(parsed.syntax_notes.len(), 1);
    assert_eq!(
        parsed.ig_draft_line.as_deref(),
        Some("CEM/CT024: derived V-M sign convention.")
    );

    let fenced_raw = format!(
        "Here is my evaluation:\n```json\n{}\n```\n",
        r#"{
            "verdict": "RETRY",
            "summary": "Sign convention for bending moment is omitted.",
            "missing_points": ["State positive sagging moment convention."],
            "follow_up_questions": ["Which face is in compression?", "Why does dM/dx = V hold?"],
            "syntax_notes": [],
            "ig_draft_line": null
        }"#
    );
    let fenced = feynman::parse_rubric_response(&fenced_raw).expect("fenced rubric JSON");
    assert_eq!(fenced.verdict, AiVerdict::Retry);
    assert_eq!(fenced.missing_points.len(), 1);
    assert_eq!(fenced.follow_up_questions.len(), 2);
    assert_eq!(fenced.ig_draft_line, None);

    let invalid_verdict = r#"{
        "verdict": "MAYBE",
        "summary": "Unclear.",
        "missing_points": [],
        "follow_up_questions": [],
        "syntax_notes": [],
        "ig_draft_line": null
    }"#;
    assert!(
        feynman::parse_rubric_response(invalid_verdict).is_err(),
        "invalid verdict must be rejected"
    );

    assert!(
        feynman::parse_rubric_response("not valid json {{{{").is_err(),
        "malformed JSON must be rejected"
    );
}

#[test]
fn soft_syntax_checker_latex_typst_and_plain() {
    let latex_bad = r"Stress $\sigma = \frac{M y}{I} with \begin{equation} x = 1";
    let latex_notes = feynman::check_report_syntax(ReportSyntax::Latex, latex_bad);
    assert!(
        !latex_notes.is_empty(),
        "LaTeX checker must flag unbalanced delimiters and begin/end"
    );
    let joined_latex = latex_notes.join(" | ").to_lowercase();
    assert!(joined_latex.contains('$'), "expected $ warning: {joined_latex}");
    assert!(
        joined_latex.contains('{') || joined_latex.contains('}') || joined_latex.contains("brace"),
        "expected brace warning: {joined_latex}"
    );
    assert!(
        joined_latex.contains("begin") || joined_latex.contains("end"),
        "expected begin/end warning: {joined_latex}"
    );

    let typst_bad = "Moment $M(x = [a + b";
    let typst_notes = feynman::check_report_syntax(ReportSyntax::Typst, typst_bad);
    assert!(
        !typst_notes.is_empty(),
        "Typst checker must flag unbalanced delimiters"
    );
    let joined_typst = typst_notes.join(" | ").to_lowercase();
    assert!(joined_typst.contains('$'), "expected $ warning: {joined_typst}");
    assert!(
        joined_typst.contains('(') || joined_typst.contains(')') || joined_typst.contains("paren"),
        "expected paren warning: {joined_typst}"
    );
    assert!(
        joined_typst.contains('[') || joined_typst.contains(']') || joined_typst.contains("bracket"),
        "expected bracket warning: {joined_typst}"
    );

    let plain_notes = feynman::check_report_syntax(
        ReportSyntax::Plain,
        "Unbalanced $ { ( [ \\begin{equation} ignored in plain mode",
    );
    assert!(
        plain_notes.is_empty(),
        "Plain syntax must return empty syntax_notes, got {plain_notes:?}"
    );
}

#[tokio::test]
async fn multimodal_image_loader_valid_and_path_traversal_rejection() {
    let (_tmp, pool, data_dir) = setup_env().await;
    let today = d("2026-12-21");
    let _ = engine::get_today_context(&pool, today).await.unwrap();

    let png_bytes = b"\x89PNG\r\n\x1a\nmultimodal-diagram-payload";
    let b64 = STANDARD.encode(png_bytes);

    let saved = attachments::save_session_image(
        &pool,
        &data_dir,
        today,
        &SaveImagePayload {
            date: "2026-12-21".to_string(),
            filename: "fbd_beam.png".to_string(),
            mime_type: "image/png".to_string(),
            data_base64: b64.clone(),
        },
    )
    .await
    .expect("save image");

    let loaded =
        attachments::load_multimodal_images(&data_dir, "2026-12-21", &saved.attached_images)
            .expect("load valid multimodal image");
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].filename, "fbd_beam.png");
    assert_eq!(loaded[0].mime_type, "image/png");
    assert_eq!(loaded[0].size_bytes, png_bytes.len() as u64);
    assert_eq!(loaded[0].data_base64, b64);

    // Reject .. traversal path.
    let traversal = AttachedImage {
        filename: "evil.png".to_string(),
        stored_path: "../../etc/passwd".to_string(),
        mime_type: "image/png".to_string(),
        size_bytes: 10,
        created_at: "2026-12-21T10:00:00Z".to_string(),
    };
    assert!(matches!(
        attachments::load_multimodal_images(&data_dir, "2026-12-21", &[traversal]),
        Err(AppError::InvalidPath(_))
    ));

    // Reject valid file located outside <app_data_dir>/attachments/<date>/.
    let outside_file = data_dir.join("outside.png");
    std::fs::write(&outside_file, png_bytes).expect("write outside file");
    let outside_img = AttachedImage {
        filename: "outside.png".to_string(),
        stored_path: outside_file.to_string_lossy().to_string(),
        mime_type: "image/png".to_string(),
        size_bytes: png_bytes.len() as u64,
        created_at: "2026-12-21T10:00:00Z".to_string(),
    };
    assert!(matches!(
        attachments::load_multimodal_images(&data_dir, "2026-12-21", &[outside_img]),
        Err(AppError::InvalidPath(_))
    ));
}

#[tokio::test]
async fn retry_override_and_retry_to_pass_lifecycle_with_mock_ollama() {
    // Part A: Attempt 1 returns RETRY -> stays IN_PROGRESS -> done without override rejected -> override succeeds with bypass_used = 1.
    let (base_url_a, hits_a, _reqs_a) = spawn_ollama_mock(
        vec![json!({
            "verdict": "RETRY",
            "summary": "Missing boundary condition at fixed support.",
            "missing_points": ["Boundary condition v(0) = 0 and theta(0) = 0 not stated."],
            "follow_up_questions": [
                "What are the deflection and slope at the clamped end?",
                "How does the shear sign affect V(x)?"
            ],
            "syntax_notes": [],
            "ig_draft_line": null
        })],
        Duration::ZERO,
    )
    .await;

    let (_tmp_a, pool_a, data_dir_a) = setup_env().await;
    let day_a = d("2026-12-21");
    let _ = engine::get_today_context(&pool_a, day_a).await.unwrap();
    let _ = engine::start_session(&pool_a, day_a).await.unwrap();
    db::update_ai_provider_config(
        &pool_a,
        &provider_input("ollama", &base_url_a, "qwen2.5:7b-instruct", 5000),
    )
    .await
    .expect("update provider config A");

    let run_a = feynman::run_feynman_gate(
        &pool_a,
        &data_dir_a,
        day_a,
        &FeynmanGateRunPayload {
            date: "2026-12-21".to_string(),
            report_syntax: ReportSyntax::Typst,
            report_text: "Beam bending equilibrium with sum Fy = 0.".to_string(),
            follow_up_answers: vec![],
        },
    )
    .await
    .expect("run feynman retry A");

    assert_eq!(hits_a.load(Ordering::SeqCst), 1);
    assert_eq!(run_a.session.status, SessionStatus::InProgress);
    assert_eq!(run_a.session.ai_verdict, AiVerdict::Retry);
    assert_eq!(run_a.feedback.verdict, AiVerdict::Retry);
    assert_eq!(run_a.feedback.missing_points.len(), 1);
    assert_eq!(run_a.feedback.follow_up_questions.len(), 2);
    assert_eq!(run_a.feedback.ig_draft_line, None);
    assert_eq!(run_a.feedback.attempt_number, 1);

    // mark_session_done WITHOUT override must be rejected.
    let reject_done = engine::mark_session_done(
        &pool_a,
        day_a,
        &MarkDonePayload {
            date: "2026-12-21".to_string(),
            actual_minutes: 45,
            report_syntax: ReportSyntax::Typst,
            report_text: "Beam bending equilibrium with sum Fy = 0.".to_string(),
            next_problem_pointer: "Beer 5.14".to_string(),
            manual_gate_override: false,
            override_reason: String::new(),
        },
    )
    .await;
    assert!(
        matches!(reject_done, Err(AppError::Validation(_))),
        "mark_session_done without override must fail when verdict is RETRY"
    );

    // Explicit manual override succeeds and records bypass_used == 1.
    let override_done = engine::mark_session_done(
        &pool_a,
        day_a,
        &MarkDonePayload {
            date: "2026-12-21".to_string(),
            actual_minutes: 45,
            report_syntax: ReportSyntax::Typst,
            report_text: "Beam bending equilibrium with sum Fy = 0.".to_string(),
            next_problem_pointer: "Beer 5.14".to_string(),
            manual_gate_override: true,
            override_reason: "Will revisit clamped BC tomorrow".to_string(),
        },
    )
    .await
    .expect("manual override must succeed");
    assert_eq!(override_done.status, SessionStatus::Done);
    assert_eq!(override_done.bypass_used, 1);

    // Part B: Separate session: Attempt 1 RETRY -> Attempt 2 with follow_up_answers returns PASS (with soft syntax_notes non-blocking).
    let (base_url_b, hits_b, _reqs_b) = spawn_ollama_mock(
        vec![
            json!({
                "verdict": "RETRY",
                "summary": "Clarify units and sign convention.",
                "missing_points": ["Units for stress (MPa) missing."],
                "follow_up_questions": ["What units are used for M, y, and I?"],
                "syntax_notes": [],
                "ig_draft_line": null
            }),
            json!({
                "verdict": "PASS",
                "summary": "Verified bending stress units and equilibrium assumptions.",
                "missing_points": [],
                "follow_up_questions": [],
                "syntax_notes": [],
                "ig_draft_line": null
            }),
        ],
        Duration::ZERO,
    )
    .await;

    let (_tmp_b, pool_b, data_dir_b) = setup_env().await;
    let day_b = d("2026-12-21");
    let _ = engine::get_today_context(&pool_b, day_b).await.unwrap();
    let _ = engine::start_session(&pool_b, day_b).await.unwrap();
    db::update_ai_provider_config(
        &pool_b,
        &provider_input("ollama", &base_url_b, "qwen2.5:7b-instruct", 5000),
    )
    .await
    .expect("update provider config B");

    // Deliberately include unbalanced LaTeX delimiters to verify syntax warnings are soft/non-blocking.
    let report_with_syntax_issue =
        r"Bending stress formula $\sigma = \frac{M y}{I} with equilibrium sum F = 0 and sum M = 0.";

    let attempt1 = feynman::run_feynman_gate(
        &pool_b,
        &data_dir_b,
        day_b,
        &FeynmanGateRunPayload {
            date: "2026-12-21".to_string(),
            report_syntax: ReportSyntax::Latex,
            report_text: report_with_syntax_issue.to_string(),
            follow_up_answers: vec![],
        },
    )
    .await
    .expect("attempt 1");
    assert_eq!(attempt1.feedback.verdict, AiVerdict::Retry);
    assert_eq!(attempt1.feedback.attempt_number, 1);

    let follow_ups = vec![FollowUpAnswer {
        question: "What units are used for M, y, and I?".to_string(),
        answer: "M in N·mm, y in mm, I in mm^4, yielding MPa (N/mm^2).".to_string(),
    }];
    let attempt2 = feynman::run_feynman_gate(
        &pool_b,
        &data_dir_b,
        day_b,
        &FeynmanGateRunPayload {
            date: "2026-12-21".to_string(),
            report_syntax: ReportSyntax::Latex,
            report_text: report_with_syntax_issue.to_string(),
            follow_up_answers: follow_ups.clone(),
        },
    )
    .await
    .expect("attempt 2");

    assert_eq!(hits_b.load(Ordering::SeqCst), 2);
    assert_eq!(attempt2.session.ai_verdict, AiVerdict::Pass);
    assert_eq!(attempt2.feedback.verdict, AiVerdict::Pass);
    assert_eq!(attempt2.feedback.attempt_number, 2);
    assert_eq!(attempt2.feedback.follow_up_qa, follow_ups);
    assert!(
        !attempt2.feedback.syntax_notes.is_empty(),
        "soft syntax_notes must still be surfaced on PASS"
    );

    let draft = attempt2
        .feedback
        .ig_draft_line
        .as_deref()
        .expect("PASS must emit non-empty ig_draft_line");
    assert!(!draft.trim().is_empty());
    assert!(
        draft.contains("CEM/CT024"),
        "ig_draft_line should reference session course CEM/CT024, got: {draft}"
    );

    // Direct helper check for build_ig_draft_line.
    let built = feynman::build_ig_draft_line(
        &attempt2.session,
        "Verified bending stress units and equilibrium assumptions.",
        None,
    );
    assert!(built.contains("CEM/CT024"));

    // Completing after PASS succeeds with bypass_used == 0.
    let done_pass = engine::mark_session_done(
        &pool_b,
        day_b,
        &MarkDonePayload {
            date: "2026-12-21".to_string(),
            actual_minutes: 75,
            report_syntax: ReportSyntax::Latex,
            report_text: report_with_syntax_issue.to_string(),
            next_problem_pointer: "Hibbeler 6.22".to_string(),
            manual_gate_override: false,
            override_reason: String::new(),
        },
    )
    .await
    .expect("mark_session_done after PASS must succeed without override");
    assert_eq!(done_pass.status, SessionStatus::Done);
    assert_eq!(done_pass.bypass_used, 0);
}

#[tokio::test]
async fn floor_mode_deterministic_local_passes_two_sentence_check() {
    let (_tmp, pool, data_dir) = setup_env().await;
    let today = d("2026-12-21");
    let _ = engine::get_today_context(&pool, today).await.unwrap();
    let _ = engine::set_session_mode(&pool, today, SessionMode::Floor)
        .await
        .unwrap();
    let _ = engine::start_session(&pool, today).await.unwrap();

    db::update_ai_provider_config(
        &pool,
        &provider_input("deterministic_local", "http://127.0.0.1:0", "local-deterministic", 5000),
    )
    .await
    .expect("set deterministic_local config");

    let result = feynman::run_feynman_gate(
        &pool,
        &data_dir,
        today,
        &FeynmanGateRunPayload {
            date: "2026-12-21".to_string(),
            report_syntax: ReportSyntax::Plain,
            report_text: "For a simply supported beam under central load P, peak bending moment occurs at midspan with M = P*L/4. Sign convention follows sagging positive compression on top fiber.".to_string(),
            follow_up_answers: vec![],
        },
    )
    .await
    .expect("deterministic_local floor run");

    assert_eq!(result.session.ai_verdict, AiVerdict::Pass);
    assert_eq!(result.feedback.verdict, AiVerdict::Pass);
    assert!(!result.feedback.fallback_used);
    let draft = result
        .feedback
        .ig_draft_line
        .as_deref()
        .expect("FLOOR PASS must emit ig_draft_line");
    assert!(!draft.trim().is_empty());
}

#[tokio::test]
async fn offline_closed_port_and_timeout_fallback_never_deadlock() {
    // 1. Closed port fallback.
    let closed_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let closed_addr = closed_listener.local_addr().unwrap();
    drop(closed_listener);
    let closed_url = format!("http://{closed_addr}");

    let (_tmp1, pool1, data_dir1) = setup_env().await;
    let today = d("2026-12-21");
    let _ = engine::get_today_context(&pool1, today).await.unwrap();
    let _ = engine::start_session(&pool1, today).await.unwrap();
    db::update_ai_provider_config(
        &pool1,
        &provider_input("ollama", &closed_url, "qwen2.5:7b-instruct", 2000),
    )
    .await
    .expect("set closed port config");

    let offline_res = tokio::time::timeout(
        Duration::from_secs(6),
        feynman::run_feynman_gate(
            &pool1,
            &data_dir1,
            today,
            &FeynmanGateRunPayload {
                date: "2026-12-21".to_string(),
                report_syntax: ReportSyntax::Typst,
                report_text: "Equilibrium checks for axial load bar.".to_string(),
                follow_up_answers: vec![],
            },
        ),
    )
    .await
    .expect("offline fallback must not hang")
    .expect("offline fallback must return Ok");

    assert_eq!(offline_res.session.ai_verdict, AiVerdict::Unavailable);
    assert_eq!(offline_res.feedback.verdict, AiVerdict::Unavailable);
    assert!(offline_res.feedback.fallback_used);
    assert!(
        offline_res
            .feedback
            .fallback_reason
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty()),
        "fallback_reason must be non-empty"
    );
    assert!(
        !offline_res.feedback.follow_up_questions.is_empty(),
        "offline fallback must supply manual self-check items in follow_up_questions"
    );
    assert_eq!(offline_res.feedback.ig_draft_line, None);

    // Verify persistence in SQLite.
    let persisted = db::get_session_by_date(&pool1, "2026-12-21")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(persisted.ai_verdict, AiVerdict::Unavailable);
    let persisted_fb: FeynmanGateFeedback =
        serde_json::from_str(&persisted.ai_feedback).expect("ai_feedback must be valid JSON");
    assert_eq!(persisted_fb.verdict, AiVerdict::Unavailable);
    assert!(persisted_fb.fallback_used);

    // 2. Timeout fallback with slow mock HTTP server.
    let (slow_url, _hits, _reqs) = spawn_ollama_mock(
        vec![json!({
            "verdict": "PASS",
            "summary": "Too late.",
            "missing_points": [],
            "follow_up_questions": [],
            "syntax_notes": [],
            "ig_draft_line": "Late"
        })],
        Duration::from_millis(3500),
    )
    .await;

    let (_tmp2, pool2, data_dir2) = setup_env().await;
    let _ = engine::get_today_context(&pool2, today).await.unwrap();
    let _ = engine::start_session(&pool2, today).await.unwrap();
    db::update_ai_provider_config(
        &pool2,
        &provider_input("ollama", &slow_url, "qwen2.5:7b-instruct", 1000),
    )
    .await
    .expect("set slow server config");

    let timeout_res = tokio::time::timeout(
        Duration::from_secs(6),
        feynman::run_feynman_gate(
            &pool2,
            &data_dir2,
            today,
            &FeynmanGateRunPayload {
                date: "2026-12-21".to_string(),
                report_syntax: ReportSyntax::Typst,
                report_text: "Checking timeout behavior without deadlock.".to_string(),
                follow_up_answers: vec![],
            },
        ),
    )
    .await
    .expect("timeout fallback must not hang or deadlock")
    .expect("timeout fallback must return Ok");

    assert_eq!(timeout_res.session.ai_verdict, AiVerdict::Unavailable);
    assert_eq!(timeout_res.feedback.verdict, AiVerdict::Unavailable);
    assert!(timeout_res.feedback.fallback_used);
    assert!(
        timeout_res
            .feedback
            .fallback_reason
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
    );
    assert_eq!(timeout_res.feedback.ig_draft_line, None);
}

#[tokio::test]
async fn approval_tracks_report_mode_and_attachments() {
    use ufpi_study_tracker_lib::models::SaveDraftPayload;
    let (_tmp, pool, _) = setup_env().await;
    let day = d("2026-12-21");
    let date = day.to_string();
    engine::get_today_context(&pool, day).await.unwrap();
    let session = engine::start_session(&pool, day).await.unwrap();
    let mut draft = SaveDraftPayload {
        date: date.clone(), report_syntax: session.report_syntax,
        report_text: "First report".into(), next_problem_pointer: "Section 3".into(),
    };
    let first = engine::save_session_draft(&pool, day, &draft).await.unwrap();
    db::update_session_ai_result(&pool, &first, AiVerdict::Pass, "{}").await.unwrap();
    draft.next_problem_pointer = "Section 4".into();
    let saved = engine::save_session_draft(&pool, day, &draft).await.unwrap();
    assert_eq!(saved.ai_verdict, AiVerdict::Pass);
    let mut done = MarkDonePayload {
        date: date.clone(), report_syntax: session.report_syntax, actual_minutes: 15,
        report_text: "Second report".into(), next_problem_pointer: "Section 4".into(),
        manual_gate_override: false, override_reason: String::new(),
    };
    assert!(engine::mark_session_done(&pool, day, &done).await.is_err());
    draft.report_text = done.report_text.clone();
    let edited = engine::save_session_draft(&pool, day, &draft).await.unwrap();
    assert_eq!(edited.ai_verdict, AiVerdict::NotRun);
    assert!(db::update_session_ai_result(&pool, &first, AiVerdict::Pass, "{}").await.is_err());
    db::update_session_ai_result(&pool, &edited, AiVerdict::Pass, "{}").await.unwrap();
    let floor = engine::set_session_mode(&pool, day, SessionMode::Floor).await.unwrap();
    assert_eq!(floor.ai_verdict, AiVerdict::NotRun);
    db::update_session_ai_result(&pool, &floor, AiVerdict::Pass, "{}").await.unwrap();
    let image = AttachedImage {
        filename: "test.png".into(), stored_path: "test.png".into(),
        mime_type: "image/png".into(), size_bytes: 1, created_at: date.clone(),
    };
    let attached = db::update_attached_images(&pool, &date, &[image]).await.unwrap();
    assert_eq!(attached.ai_verdict, AiVerdict::NotRun);
    assert!(db::update_session_ai_result(&pool, &floor, AiVerdict::Pass, "{}").await.is_err());
    done.manual_gate_override = true;
    let completed = engine::mark_session_done(&pool, day, &done).await.unwrap();
    assert_eq!(completed.bypass_used, 1);
    assert!(db::update_session_ai_result(&pool, &attached, AiVerdict::Pass, "{}").await.is_err());
    let persisted = db::get_session_by_date(&pool, &date).await.unwrap().unwrap();
    assert_eq!(persisted.ai_feedback, completed.ai_feedback);
    assert_eq!(persisted.ai_verdict, AiVerdict::NotRun);
}

#[tokio::test]
async fn archival_rejects_both_gate_start_and_late_response() {
    let (_tmp, pool, _) = setup_env().await;
    let day = d("2026-12-21");
    engine::get_today_context(&pool, day).await.unwrap();
    let prior = engine::start_session(&pool, day).await.unwrap();
    engine::get_today_context(&pool, d("2026-12-22")).await.unwrap();
    assert!(db::update_session_ai_result(&pool, &prior, AiVerdict::Pass, "{}").await.is_err());
    assert!(db::save_feynman_input_state(
        &pool, &prior.date, prior.report_syntax, "late", SessionStatus::InProgress,
    ).await.is_err());
    let archived = db::get_session_by_date(&pool, &prior.date).await.unwrap().unwrap();
    assert_eq!(archived.status, SessionStatus::Skipped);
    assert_eq!(archived.report_text, prior.report_text);
    assert_eq!(archived.ai_feedback, prior.ai_feedback);
}
