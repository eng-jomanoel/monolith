use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::net::{SocketAddr, UdpSocket};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::{Local, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::SqlitePool;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use crate::attachments;
use crate::blocker;
use crate::db;
use crate::engine;
use crate::models::{
    AppError, LanSyncStatePayload, SaveImagePayload, SessionStatus, A36_REQUIRED_ALLOWLIST,
    LAN_ATTACHMENT_MAX_BYTES,
};

const MAX_HTTP_HEADER_BYTES: usize = 32 * 1024;
const MAX_HTTP_BODY_BYTES: usize = 16 * 1024 * 1024;
const ALLOWED_LAN_MIMES: [&str; 3] = ["image/png", "image/jpeg", "image/webp"];
const DEVICE_TARGET: &str = "Samsung Galaxy A36";
const OFFLINE_FALLBACK_POLICY: &str = "enforce_last_synced_deadline_time";

static TOKEN_COUNTER: AtomicU64 = AtomicU64::new(1);

pub struct LanSyncServerHandle {
    bound_addr: SocketAddr,
    pairing_token: String,
    shutdown_tx: Option<oneshot::Sender<()>>,
    join_handle: Option<JoinHandle<()>>,
}

impl LanSyncServerHandle {
    pub fn bound_addr(&self) -> SocketAddr {
        self.bound_addr
    }

    pub fn pairing_token(&self) -> &str {
        &self.pairing_token
    }

    pub async fn shutdown(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.join_handle.take() {
            let _ = handle.await;
        }
    }
}

pub fn generate_pairing_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = u64::from(std::process::id());
    let seq = TOKEN_COUNTER.fetch_add(1, Ordering::Relaxed);

    let mut h1 = RandomState::new().build_hasher();
    h1.write_u128(nanos);
    h1.write_u64(pid);
    h1.write_u64(seq);
    let part1 = h1.finish();

    let mut h2 = RandomState::new().build_hasher();
    h2.write_u64(part1.rotate_left(17));
    h2.write_u128(nanos.wrapping_mul(31));
    h2.write_u64(seq.wrapping_add(pid));
    let part2 = h2.finish();

    format!("{part1:016x}{part2:016x}")
}

pub fn detect_local_lan_ip() -> String {
    let socket = match UdpSocket::bind("0.0.0.0:0") {
        Ok(s) => s,
        Err(_) => return "127.0.0.1".to_string(),
    };
    if socket.connect("10.255.255.255:1").is_err()
        && socket.connect("192.0.2.1:80").is_err()
    {
        return "127.0.0.1".to_string();
    }
    match socket.local_addr() {
        Ok(addr) => {
            let ip = addr.ip();
            if ip.is_unspecified() {
                "127.0.0.1".to_string()
            } else {
                ip.to_string()
            }
        }
        Err(_) => "127.0.0.1".to_string(),
    }
}

pub fn build_pairing_payload_json(
    local_ip: &str,
    port: u16,
    pairing_token: &str,
    device_name: &str,
) -> String {
    let payload = json!({
        "base_url": format!("http://{local_ip}:{port}"),
        "local_ip": local_ip,
        "port": port,
        "pairing_token": pairing_token,
        "device_name": device_name,
        "allowlist": A36_REQUIRED_ALLOWLIST,
        "offline_fallback_policy": OFFLINE_FALLBACK_POLICY,
        "max_attachment_bytes": LAN_ATTACHMENT_MAX_BYTES,
    });
    payload.to_string()
}

pub async fn start_lan_sync_server(
    pool: SqlitePool,
    app_data_dir: PathBuf,
    bind_addr: SocketAddr,
    pairing_token: String,
    date_override: Arc<Mutex<Option<NaiveDate>>>,
) -> Result<LanSyncServerHandle, AppError> {
    if pairing_token.trim().is_empty() {
        return Err(AppError::Validation(
            "pairing_token cannot be empty".to_string(),
        ));
    }

    let listener = TcpListener::bind(bind_addr).await?;
    let bound_addr = listener.local_addr()?;
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();

    let token_arc = Arc::new(pairing_token.clone());
    let app_dir_arc = Arc::new(app_data_dir);

    let join_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => {
                    break;
                }
                accept_res = listener.accept() => {
                    match accept_res {
                        Ok((stream, peer_addr)) => {
                            let pool = pool.clone();
                            let app_dir = Arc::clone(&app_dir_arc);
                            let token = Arc::clone(&token_arc);
                            let date_override = Arc::clone(&date_override);
                            tokio::spawn(async move {
                                let _ = handle_connection(
                                    stream,
                                    peer_addr,
                                    pool,
                                    app_dir,
                                    token,
                                    date_override,
                                ).await;
                            });
                        }
                        Err(_) => {
                            tokio::time::sleep(Duration::from_millis(25)).await;
                        }
                    }
                }
            }
        }
    });

    Ok(LanSyncServerHandle {
        bound_addr,
        pairing_token,
        shutdown_tx: Some(shutdown_tx),
        join_handle: Some(join_handle),
    })
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let max_len = a.len().max(b.len());
    let mut diff: u8 = u8::from(a.len() != b.len());
    for i in 0..max_len {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_auth_token(headers: &HashMap<String, String>) -> Option<&str> {
    if let Some(auth) = headers.get("authorization") {
        let trimmed = auth.trim();
        if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
            let token = trimmed[7..].trim();
            if !token.is_empty() {
                return Some(token);
            }
        }
    }
    if let Some(header_tok) = headers.get("x-pairing-token") {
        let token = header_tok.trim();
        if !token.is_empty() {
            return Some(token);
        }
    }
    None
}

struct HttpRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn write_json_response(
    stream: &mut TcpStream,
    status_code: u16,
    reason: &str,
    body: &str,
) -> std::io::Result<()> {
    let bytes = body.as_bytes();
    let header = format!(
        "HTTP/1.1 {status_code} {reason}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         Cache-Control: no-store\r\n\
         \r\n",
        bytes.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(bytes).await?;
    stream.flush().await
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

async fn read_http_request(stream: &mut TcpStream) -> Result<HttpRequest, (u16, &'static str, &'static str)> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];

    let header_end = loop {
        let read_res = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut chunk))
            .await
            .map_err(|_| (408, "Request Timeout", r#"{"error":"request_timeout"}"#))?;
        let n = read_res.map_err(|_| (400, "Bad Request", r#"{"error":"read_error"}"#))?;
        if n == 0 {
            return Err((400, "Bad Request", r#"{"error":"empty_request"}"#));
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > MAX_HTTP_HEADER_BYTES {
            return Err((431, "Request Header Fields Too Large", r#"{"error":"headers_too_large"}"#));
        }
    };

    let header_text = std::str::from_utf8(&buf[..header_end])
        .map_err(|_| (400, "Bad Request", r#"{"error":"invalid_header_utf8"}"#))?;
    let mut lines = header_text.split("\r\n");
    let request_line = lines
        .next()
        .ok_or((400, "Bad Request", r#"{"error":"missing_request_line"}"#))?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or((400, "Bad Request", r#"{"error":"missing_method"}"#))?
        .to_ascii_uppercase();
    let raw_target = parts
        .next()
        .ok_or((400, "Bad Request", r#"{"error":"missing_path"}"#))?;
    let path = raw_target
        .split('?')
        .next()
        .unwrap_or(raw_target)
        .to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }

    let content_length = match headers.get("content-length") {
        Some(raw) => raw
            .parse::<usize>()
            .map_err(|_| (400, "Bad Request", r#"{"error":"invalid_content_length"}"#))?,
        None => 0,
    };

    if content_length > MAX_HTTP_BODY_BYTES {
        return Err((413, "Payload Too Large", r#"{"error":"payload_too_large"}"#));
    }

    if let Some(expect) = headers.get("expect") {
        if expect.eq_ignore_ascii_case("100-continue") {
            let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await;
        }
    }

    let body_start = header_end + 4;
    let mut body = Vec::with_capacity(content_length);
    if buf.len() > body_start {
        let take = (buf.len() - body_start).min(content_length);
        body.extend_from_slice(&buf[body_start..body_start + take]);
    }

    while body.len() < content_length {
        let remaining = content_length - body.len();
        let to_read = remaining.min(chunk.len());
        let read_res = tokio::time::timeout(
            Duration::from_secs(15),
            stream.read(&mut chunk[..to_read]),
        )
        .await
        .map_err(|_| (408, "Request Timeout", r#"{"error":"body_timeout"}"#))?;
        let n = read_res.map_err(|_| (400, "Bad Request", r#"{"error":"body_read_error"}"#))?;
        if n == 0 {
            return Err((400, "Bad Request", r#"{"error":"truncated_body"}"#));
        }
        body.extend_from_slice(&chunk[..n]);
    }

    Ok(HttpRequest {
        method,
        path,
        headers,
        body,
    })
}

#[derive(Debug, Deserialize)]
struct LanAttachmentRequest {
    #[serde(default)]
    date: Option<String>,
    filename: String,
    mime_type: String,
    data_base64: String,
    #[serde(default)]
    source_device: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
struct LanHeartbeatRequest {
    #[serde(default)]
    device_name: Option<String>,
}

fn active_today_from_override(date_override: &Arc<Mutex<Option<NaiveDate>>>) -> NaiveDate {
    date_override
        .lock()
        .ok()
        .and_then(|g| *g)
        .unwrap_or_else(engine::local_today)
}

async fn handle_connection(
    mut stream: TcpStream,
    peer_addr: SocketAddr,
    pool: SqlitePool,
    app_data_dir: Arc<PathBuf>,
    expected_token: Arc<String>,
    date_override: Arc<Mutex<Option<NaiveDate>>>,
) -> std::io::Result<()> {
    let req = match read_http_request(&mut stream).await {
        Ok(r) => r,
        Err((code, reason, body)) => {
            return write_json_response(&mut stream, code, reason, body).await;
        }
    };

    let provided = extract_auth_token(&req.headers).unwrap_or("");
    if !constant_time_eq(provided.as_bytes(), expected_token.as_bytes()) {
        return write_json_response(&mut stream, 401, "Unauthorized", r#"{"error":"unauthorized"}"#)
            .await;
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/sync/state") => {
            let today = active_today_from_override(&date_override);
            match handle_sync_state(&pool, today).await {
                Ok(body) => write_json_response(&mut stream, 200, "OK", &body).await,
                Err(err) => {
                    let body = json!({ "error": err.to_string() }).to_string();
                    write_json_response(&mut stream, 500, "Internal Server Error", &body).await
                }
            }
        }
        ("POST", "/sync/attachment") => {
            let today = active_today_from_override(&date_override);
            let (code, reason, body) =
                handle_sync_attachment(&pool, &app_data_dir, today, &req.body).await;
            write_json_response(&mut stream, code, reason, &body).await
        }
        ("POST", "/sync/heartbeat") => {
            let (code, reason, body) =
                handle_sync_heartbeat(&pool, peer_addr, &req.body).await;
            write_json_response(&mut stream, code, reason, &body).await
        }
        _ => write_json_response(&mut stream, 404, "Not Found", r#"{"error":"not_found"}"#).await,
    }
}

async fn handle_sync_state(pool: &SqlitePool, today: NaiveDate) -> Result<String, AppError> {
    let ctx = engine::get_today_context(pool, today).await?;
    let blocker_cfg = db::get_blocker_config(pool).await?;
    let has_bypass = db::has_blocker_bypass_for_date(pool, &ctx.session.date).await?;
    let deadline_time = blocker::parse_hhmm(&blocker_cfg.deadline_time)?;
    let now_time = Local::now().time();

    let lock_active = if ctx.session.status.is_terminal() || has_bypass || ctx.is_buffer_off {
        false
    } else if ctx.session.status == SessionStatus::InProgress {
        true
    } else {
        blocker_cfg.enabled && now_time >= deadline_time
    };

    let payload = LanSyncStatePayload {
        date: ctx.session.date,
        course: ctx.session.course,
        mode: ctx.session.mode,
        status: ctx.session.status,
        deadline_time: blocker_cfg.deadline_time,
        soft_warning_time: blocker_cfg.soft_warning_time,
        lock_active,
        allowlist: A36_REQUIRED_ALLOWLIST
            .iter()
            .map(|s| s.to_string())
            .collect(),
        device_target: DEVICE_TARGET.to_string(),
        offline_fallback_policy: OFFLINE_FALLBACK_POLICY.to_string(),
        synced_at: Utc::now().to_rfc3339(),
    };

    Ok(serde_json::to_string(&payload)?)
}

async fn handle_sync_attachment(
    pool: &SqlitePool,
    app_data_dir: &PathBuf,
    today: NaiveDate,
    body: &[u8],
) -> (u16, &'static str, String) {
    let req: LanAttachmentRequest = match serde_json::from_slice(body) {
        Ok(r) => r,
        Err(err) => {
            return (
                400,
                "Bad Request",
                json!({ "error": format!("invalid json body: {err}") }).to_string(),
            );
        }
    };

    let normalized_mime = req.mime_type.trim().to_ascii_lowercase();
    if !ALLOWED_LAN_MIMES.contains(&normalized_mime.as_str()) {
        return (
            400,
            "Bad Request",
            json!({
                "error": format!(
                    "unsupported mime_type '{}': only image/png, image/jpeg, image/webp allowed",
                    req.mime_type
                )
            })
            .to_string(),
        );
    }

    if req.filename.trim().is_empty()
        || req.filename.contains('\0')
        || req.filename.contains('/')
        || req.filename.contains('\\')
        || req.filename.contains("..")
    {
        return (
            400,
            "Bad Request",
            json!({ "error": "invalid or unsafe filename" }).to_string(),
        );
    }

    let b64_trimmed = req.data_base64.trim();
    let b64_payload = if let Some(idx) = b64_trimmed.find(";base64,") {
        &b64_trimmed[(idx + ";base64,".len())..]
    } else {
        b64_trimmed
    };
    let decoded = match STANDARD.decode(b64_payload) {
        Ok(bytes) => bytes,
        Err(err) => {
            return (
                400,
                "Bad Request",
                json!({ "error": format!("invalid base64 payload: {err}") }).to_string(),
            );
        }
    };

    if decoded.is_empty() {
        return (
            400,
            "Bad Request",
            json!({ "error": "attachment payload cannot be empty" }).to_string(),
        );
    }

    if decoded.len() > LAN_ATTACHMENT_MAX_BYTES {
        return (
            413,
            "Payload Too Large",
            json!({
                "error": format!(
                    "attachment exceeds maximum LAN size of {LAN_ATTACHMENT_MAX_BYTES} bytes"
                )
            })
            .to_string(),
        );
    }

    let target_date = match req.date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) => match engine::parse_date(d) {
            Ok(parsed) => engine::format_date(parsed),
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": err.to_string() }).to_string(),
                );
            }
        },
        None => engine::format_date(today),
    };

    // Ensure today's session exists before saving attachment.
    if let Err(err) = engine::get_today_context(pool, today).await {
        return (
            500,
            "Internal Server Error",
            json!({ "error": err.to_string() }).to_string(),
        );
    }

    let save_payload = SaveImagePayload {
        date: target_date,
        filename: req.filename,
        mime_type: normalized_mime,
        data_base64: b64_payload.to_string(),
    };

    let updated_session =
        match attachments::save_session_image(pool, app_data_dir, today, &save_payload).await {
            Ok(s) => s,
            Err(err) => {
                let (code, reason) = match err {
                    AppError::InvalidPath(_) | AppError::Validation(_) | AppError::Base64(_) => {
                        (400, "Bad Request")
                    }
                    AppError::ImmutableSession(_) => (409, "Conflict"),
                    AppError::NotFound(_) => (404, "Not Found"),
                    _ => (500, "Internal Server Error"),
                };
                return (code, reason, json!({ "error": err.to_string() }).to_string());
            }
        };

    let attached = match updated_session.attached_images.last() {
        Some(a) => a,
        None => {
            return (
                500,
                "Internal Server Error",
                json!({ "error": "attachment was not persisted on session" }).to_string(),
            );
        }
    };

    let source_device = req
        .source_device
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEVICE_TARGET);

    let inbox_item = match db::insert_lan_inbox_item(
        pool,
        &updated_session.date,
        &attached.filename,
        &attached.stored_path,
        &attached.mime_type,
        attached.size_bytes as i64,
        source_device,
        &attached.created_at,
    )
    .await
    {
        Ok(item) => item,
        Err(err) => {
            return (
                500,
                "Internal Server Error",
                json!({ "error": err.to_string() }).to_string(),
            );
        }
    };

    let resp = json!({
        "ok": true,
        "inbox_item": inbox_item,
        "session_date": updated_session.date,
        "total_attachments": updated_session.attached_images.len(),
    });
    (201, "Created", resp.to_string())
}

async fn handle_sync_heartbeat(
    pool: &SqlitePool,
    peer_addr: SocketAddr,
    body: &[u8],
) -> (u16, &'static str, String) {
    let req: LanHeartbeatRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        LanHeartbeatRequest::default()
    } else {
        match serde_json::from_slice(body) {
            Ok(r) => r,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": format!("invalid json body: {err}") }).to_string(),
                );
            }
        }
    };

    let now = Utc::now().to_rfc3339();
    let client_ip = peer_addr.ip().to_string();
    match db::record_lan_heartbeat(pool, &client_ip, req.device_name.as_deref(), &now).await {
        Ok(cfg) => {
            let resp = json!({
                "ok": true,
                "last_heartbeat_at": cfg.last_heartbeat_at,
                "device_name": cfg.device_name,
                "server_time": now,
            });
            (200, "OK", resp.to_string())
        }
        Err(err) => (
            500,
            "Internal Server Error",
            json!({ "error": err.to_string() }).to_string(),
        ),
    }
}
