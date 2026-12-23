use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::db;
use crate::engine;
use crate::models::{AppError, AttachedImage, RemoveImagePayload, SaveImagePayload, SessionRecord};

const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_MULTIMODAL_IMAGES: usize = 6;
const MAX_MULTIMODAL_TOTAL_BYTES: u64 = 15 * 1024 * 1024;
const MAX_FILENAME_LEN: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MultimodalImagePayload {
    pub filename: String,
    pub mime_type: String,
    pub data_base64: String,
    pub size_bytes: u64,
}

static FILE_SEQ: AtomicU64 = AtomicU64::new(0);

fn attachments_root(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("attachments")
}

fn extension_for_mime(mime_type: &str) -> Result<(&'static str, &'static str), AppError> {
    match mime_type.trim().to_ascii_lowercase().as_str() {
        "image/png" => Ok(("image/png", "png")),
        "image/jpeg" | "image/jpg" => Ok(("image/jpeg", "jpg")),
        "image/webp" => Ok(("image/webp", "webp")),
        "image/gif" => Ok(("image/gif", "gif")),
        other => Err(AppError::Validation(format!(
            "unsupported image mime type: {other}"
        ))),
    }
}

fn mime_for_extension(path: &Path) -> Result<&'static str, AppError> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => Ok("image/png"),
        "jpg" | "jpeg" => Ok("image/jpeg"),
        "webp" => Ok("image/webp"),
        "gif" => Ok("image/gif"),
        other => Err(AppError::Validation(format!(
            "unsupported attachment file extension: {other}"
        ))),
    }
}

fn sanitize_filename(raw_name: &str, default_ext: &str) -> Result<String, AppError> {
    if raw_name.trim().is_empty() {
        return Err(AppError::Validation("filename cannot be empty".to_string()));
    }
    if raw_name.contains('\0')
        || raw_name.contains('/')
        || raw_name.contains('\\')
        || raw_name.contains("..")
    {
        return Err(AppError::InvalidPath(format!(
            "unsafe filename rejected: {raw_name}"
        )));
    }

    let cleaned: String = raw_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else if c.is_whitespace() {
                '_'
            } else {
                '_'
            }
        })
        .collect();

    let trimmed = cleaned.trim_matches('.').trim_matches('_');
    if trimmed.is_empty() {
        return Err(AppError::Validation(format!(
            "filename contains no usable characters: {raw_name}"
        )));
    }

    let with_ext = if Path::new(trimmed).extension().is_some() {
        trimmed.to_string()
    } else {
        format!("{trimmed}.{default_ext}")
    };

    if with_ext.len() <= MAX_FILENAME_LEN {
        Ok(with_ext)
    } else {
        let ext = Path::new(&with_ext)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or(default_ext);
        let stem_budget = MAX_FILENAME_LEN.saturating_sub(ext.len() + 1);
        let stem: String = with_ext.chars().take(stem_budget).collect();
        let stem = stem.trim_end_matches('.');
        Ok(format!("{stem}.{ext}"))
    }
}

fn has_parent_dir_component(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::ParentDir))
}

fn canonicalize_attachments_root(app_data_dir: &Path, create: bool) -> Result<PathBuf, AppError> {
    let root = attachments_root(app_data_dir);
    if create {
        fs::create_dir_all(&root)?;
    }
    if !root.exists() {
        return Err(AppError::InvalidPath(
            "attachments directory does not exist".to_string(),
        ));
    }
    Ok(fs::canonicalize(&root)?)
}

fn resolve_existing_attachment_path(
    app_data_dir: &Path,
    stored_path: &str,
) -> Result<PathBuf, AppError> {
    if stored_path.trim().is_empty() || stored_path.contains('\0') {
        return Err(AppError::InvalidPath("empty or null attachment path".to_string()));
    }
    let raw_path = Path::new(stored_path);
    if has_parent_dir_component(raw_path) {
        return Err(AppError::InvalidPath(
            "path traversal component rejected".to_string(),
        ));
    }
    let canonical_root = canonicalize_attachments_root(app_data_dir, false)?;
    let canonical_target = fs::canonicalize(raw_path).map_err(|_| {
        AppError::InvalidPath(format!("attachment file not found or inaccessible: {stored_path}"))
    })?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(AppError::InvalidPath(
            "attachment path is outside attachments directory".to_string(),
        ));
    }
    if !canonical_target.is_file() {
        return Err(AppError::InvalidPath(
            "attachment path does not point to a file".to_string(),
        ));
    }
    Ok(canonical_target)
}

fn validate_removal_target_path(
    app_data_dir: &Path,
    stored_path: &str,
) -> Result<Option<PathBuf>, AppError> {
    if stored_path.trim().is_empty() || stored_path.contains('\0') {
        return Err(AppError::InvalidPath("empty or null attachment path".to_string()));
    }
    let raw_path = Path::new(stored_path);
    if has_parent_dir_component(raw_path) {
        return Err(AppError::InvalidPath(
            "path traversal component rejected".to_string(),
        ));
    }
    if !raw_path.exists() {
        let root = attachments_root(app_data_dir);
        if !raw_path.starts_with(&root) {
            return Err(AppError::InvalidPath(
                "attachment path is outside attachments directory".to_string(),
            ));
        }
        return Ok(None);
    }
    let canonical = resolve_existing_attachment_path(app_data_dir, stored_path)?;
    Ok(Some(canonical))
}

fn decode_image_base64(input: &str) -> Result<Vec<u8>, AppError> {
    let trimmed = input.trim();
    let payload = if let Some(idx) = trimmed.find(";base64,") {
        &trimmed[(idx + ";base64,".len())..]
    } else {
        trimmed
    };
    let bytes = STANDARD.decode(payload)?;
    if bytes.is_empty() {
        return Err(AppError::Validation("image data cannot be empty".to_string()));
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(AppError::Validation(format!(
            "image exceeds maximum allowed size of {MAX_IMAGE_BYTES} bytes"
        )));
    }
    Ok(bytes)
}

// Both the desktop and LAN replace the same JSON array. Hold the lock from
// reading that array through committing the new version, including removals.
static IMAGE_EDIT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn save_session_image(
    pool: &SqlitePool,
    app_data_dir: &Path,
    today: NaiveDate,
    payload: &SaveImagePayload,
) -> Result<SessionRecord, AppError> {
    Ok(save_image(pool, app_data_dir, today, payload, None).await?.0)
}

pub(crate) async fn save_image(
    pool: &SqlitePool,
    app_data_dir: &Path,
    today: NaiveDate,
    payload: &SaveImagePayload,
    source: Option<&str>,
) -> Result<(SessionRecord, Option<crate::models::LanInboxItem>), AppError> {
    let _validated_date = engine::parse_date(&payload.date)?;
    let _guard = IMAGE_EDIT.lock().await;
    let mut session =
        engine::require_mutable_session_for_date(pool, today, &payload.date).await?;

    let (normalized_mime, default_ext) = extension_for_mime(&payload.mime_type)?;
    let safe_name = sanitize_filename(&payload.filename, default_ext)?;
    let bytes = decode_image_base64(&payload.data_base64)?;

    let canonical_root = canonicalize_attachments_root(app_data_dir, true)?;
    let date_dir = canonical_root.join(&payload.date);
    fs::create_dir_all(&date_dir)?;
    let canonical_date_dir = fs::canonicalize(&date_dir)?;
    if !canonical_date_dir.starts_with(&canonical_root) {
        return Err(AppError::InvalidPath(
            "resolved date directory is outside attachments root".to_string(),
        ));
    }

    let now = Utc::now();
    let seq = FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let stored_filename = format!("{}_{}_{}", now.timestamp_millis(), seq, safe_name);
    let target_path = canonical_date_dir.join(&stored_filename);
    if !target_path.starts_with(&canonical_root) {
        return Err(AppError::InvalidPath(
            "resolved file path is outside attachments root".to_string(),
        ));
    }

    fs::write(&target_path, &bytes)?;

    let stored_path_str = target_path.to_string_lossy().to_string();
    let attachment = AttachedImage {
        filename: safe_name,
        stored_path: stored_path_str,
        mime_type: normalized_mime.to_string(),
        size_bytes: bytes.len() as u64,
        created_at: now.to_rfc3339(),
    };

    session.attached_images.push(attachment);
    match db::persist_images(pool, &payload.date, &session.attached_images, source).await {
        Ok(updated) => Ok(updated),
        Err(err) => {
            let _ = fs::remove_file(&target_path);
            Err(err)
        }
    }
}

pub async fn remove_session_image(
    pool: &SqlitePool,
    app_data_dir: &Path,
    today: NaiveDate,
    payload: &RemoveImagePayload,
) -> Result<SessionRecord, AppError> {
    let _validated_date = engine::parse_date(&payload.date)?;
    let _guard = IMAGE_EDIT.lock().await;
    let mut session =
        engine::require_mutable_session_for_date(pool, today, &payload.date).await?;

    let validated_existing = validate_removal_target_path(app_data_dir, &payload.stored_path)?;

    let target_canonical = validated_existing.as_deref();
    session.attached_images.retain(|img| {
        if img.stored_path == payload.stored_path {
            return false;
        }
        if let Some(target) = target_canonical {
            if let Ok(img_canon) = fs::canonicalize(&img.stored_path) {
                return img_canon != target;
            }
        }
        true
    });

    let updated = db::update_attached_images(pool, &payload.date, &session.attached_images).await?;

    if let Some(path) = validated_existing {
        let _ = fs::remove_file(path);
    }

    Ok(updated)
}

pub fn read_attachment_data_url(
    app_data_dir: &Path,
    stored_path: &str,
) -> Result<String, AppError> {
    let canonical_path = resolve_existing_attachment_path(app_data_dir, stored_path)?;
    let mime = mime_for_extension(&canonical_path)?;
    let bytes = fs::read(&canonical_path)?;
    let encoded = STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

pub fn load_multimodal_images(
    app_data_dir: &Path,
    date: &str,
    images: &[AttachedImage],
) -> Result<Vec<MultimodalImagePayload>, AppError> {
    let _validated_date = engine::parse_date(date)?;
    if images.is_empty() {
        return Ok(Vec::new());
    }
    if images.len() > MAX_MULTIMODAL_IMAGES {
        return Err(AppError::Validation(format!(
            "too many attached images for multimodal evaluation: {} (max {MAX_MULTIMODAL_IMAGES})",
            images.len()
        )));
    }

    let canonical_root = canonicalize_attachments_root(app_data_dir, false)?;
    let date_dir = canonical_root.join(date);
    if !date_dir.exists() {
        return Err(AppError::InvalidPath(format!(
            "attachments directory for date {date} does not exist"
        )));
    }
    let canonical_date_dir = fs::canonicalize(&date_dir)?;
    if !canonical_date_dir.starts_with(&canonical_root) {
        return Err(AppError::InvalidPath(
            "resolved date directory is outside attachments root".to_string(),
        ));
    }

    let mut payloads = Vec::with_capacity(images.len());
    let mut total_bytes: u64 = 0;

    for img in images {
        if img.stored_path.trim().is_empty() || img.stored_path.contains('\0') {
            return Err(AppError::InvalidPath(
                "empty or null attachment path".to_string(),
            ));
        }
        let raw_path = Path::new(&img.stored_path);
        if has_parent_dir_component(raw_path) {
            return Err(AppError::InvalidPath(
                "path traversal component rejected".to_string(),
            ));
        }
        let canonical_target = fs::canonicalize(raw_path).map_err(|_| {
            AppError::InvalidPath(format!(
                "attachment file not found or inaccessible: {}",
                img.stored_path
            ))
        })?;
        if !canonical_target.starts_with(&canonical_date_dir) {
            return Err(AppError::InvalidPath(format!(
                "attachment path is outside date directory {date}"
            )));
        }
        if !canonical_target.is_file() {
            return Err(AppError::InvalidPath(
                "attachment path does not point to a file".to_string(),
            ));
        }

        let canonical_mime = mime_for_extension(&canonical_target)?;
        if !img.mime_type.trim().is_empty() {
            let (declared_mime, _) = extension_for_mime(&img.mime_type)?;
            if declared_mime != canonical_mime {
                return Err(AppError::Validation(format!(
                    "attachment mime type '{}' does not match file extension ({canonical_mime})",
                    img.mime_type
                )));
            }
        }

        let bytes = fs::read(&canonical_target)?;
        let size_bytes = bytes.len() as u64;
        total_bytes = total_bytes.checked_add(size_bytes).ok_or_else(|| {
            AppError::Validation("total attached image size overflow".to_string())
        })?;
        if total_bytes > MAX_MULTIMODAL_TOTAL_BYTES {
            return Err(AppError::Validation(format!(
                "total multimodal image size exceeds limit of {MAX_MULTIMODAL_TOTAL_BYTES} bytes"
            )));
        }

        payloads.push(MultimodalImagePayload {
            filename: img.filename.clone(),
            mime_type: canonical_mime.to_string(),
            data_base64: STANDARD.encode(&bytes),
            size_bytes,
        });
    }

    Ok(payloads)
}
