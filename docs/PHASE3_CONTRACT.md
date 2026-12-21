# UFPI 2027.1 Study Tracker — Phase 3 Locked Contract

> **Status:** LOCKED before parallel swarm edits (`r3`, `u3`, `q3`).
> **Base branch:** `feat/phase2-feynman-gate` (`7b450ba`)
> **Integration branch:** `feat/phase3-blocker-sync` (never push directly to `main`).

## 1. Scope & Hard Negatives
- **Phase 3:** Windows 10 Pro 20:00 distraction blocker (`deadline_blocker_arm` + config/status/bypass/audit) and local LAN sync HTTP server for **Samsung Galaxy A36** (`lan_sync_start` + stop/status/token rotation/inbox).
- **Platform invariants:**
  - Target desktop OS: **Windows 10 Pro** (standard Win32 / `tasklist` / `taskkill` polling and optional guarded `hosts` marker block; NO Windows 11-only APIs or UI assumptions).
  - Target mobile device: strictly **Samsung Galaxy A36**.
- **Hard negatives (strictly forbidden across code/copy/dependencies):**
  - NO cloud servers, NO telemetry, NO external CDN URLs; strict offline CSP preserved in `src-tauri/tauri.conf.json`.
  - NO XP, streaks, badges, leaderboards, gamification, guilt/shame/lazy copy.
  - NO physical agenda / paper / notebook metaphors.
  - NO CNC projects.
  - NO Galaxy A12 / `a12` references.
  - NO Solarized Dark tokens (strictly preserve Phase 2's 10-token monochrome dark palette: `#000000`, `#0c0d10`, `#14161a`, `#262a30`, `#e6e8eb`, `#9aa0a6`, `#6b8afd`, `#4f9d69`, `#c99a2e`, `#c94a4a`).
  - **A36 Allowlist invariant:** NEVER block `emergency_calls`, `phone_sms`, `alarms`, or `camera_timelapse` (for `@eng.jomanoel` reels).

## 2. File Ownership (No Cross-Lane Edits)
- **Coordinator (Contract Lock only):** `docs/PHASE3_CONTRACT.md`, `src/types/contract.ts`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`.
- **`r3` (Rust/Backend):** `src-tauri/src/**` and `src-tauri/migrations/**` ONLY.
- **`u3` (Frontend/UI):** `src/**` (excluding `src/types/contract.ts` and `*.test.ts`) ONLY.
- **`q3` (Verification):** `src-tauri/tests/**`, `tests/**`, `scripts/verify/**` ONLY.

## 3. SQLite Migration 004 (`src-tauri/migrations/004_sync_blocker.sql`)
```sql
CREATE TABLE IF NOT EXISTS blocker_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  dry_run INTEGER NOT NULL DEFAULT 1,
  soft_warning_time TEXT NOT NULL DEFAULT '19:00',
  deadline_time TEXT NOT NULL DEFAULT '20:00',
  blocked_processes TEXT NOT NULL DEFAULT '["Discord.exe","Vesktop.exe","Steam.exe","EpicGamesLauncher.exe","Spotify.exe"]',
  allowed_processes TEXT NOT NULL DEFAULT '["ufpi-study-tracker.exe","Code.exe","SumatraPDF.exe","Acrobat.exe","calc.exe","Calculator.exe","obsidian.exe","typst.exe"]',
  hosts_block_enabled INTEGER NOT NULL DEFAULT 0,
  blocked_domains TEXT NOT NULL DEFAULT '["www.youtube.com","youtube.com","www.reddit.com","reddit.com","x.com","twitter.com","www.twitch.tv","twitch.tv"]'
);

INSERT OR IGNORE INTO blocker_config (
  id, enabled, dry_run, soft_warning_time, deadline_time,
  blocked_processes, allowed_processes, hosts_block_enabled, blocked_domains
) VALUES (
  1, 1, 1, '19:00', '20:00',
  '["Discord.exe","Vesktop.exe","Steam.exe","EpicGamesLauncher.exe","Spotify.exe"]',
  '["ufpi-study-tracker.exe","Code.exe","SumatraPDF.exe","Acrobat.exe","calc.exe","Calculator.exe","obsidian.exe","typst.exe"]',
  0,
  '["www.youtube.com","youtube.com","www.reddit.com","reddit.com","x.com","twitter.com","www.twitch.tv","twitch.tv"]'
);

CREATE TABLE IF NOT EXISTS blocker_bypass_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  confirmation_phrase TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lan_sync_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  bind_port INTEGER NOT NULL DEFAULT 47360,
  pairing_token TEXT NOT NULL DEFAULT '',
  device_name TEXT NOT NULL DEFAULT 'Samsung Galaxy A36',
  last_heartbeat_at TEXT NOT NULL DEFAULT '',
  last_client_ip TEXT NOT NULL DEFAULT ''
);

INSERT OR IGNORE INTO lan_sync_config (
  id, enabled, bind_port, pairing_token, device_name, last_heartbeat_at, last_client_ip
) VALUES (
  1, 0, 47360, '', 'Samsung Galaxy A36', '', ''
);

CREATE TABLE IF NOT EXISTS lan_sync_inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  source_device TEXT NOT NULL DEFAULT 'Samsung Galaxy A36',
  received_at TEXT NOT NULL
);
```

## 4. Windows 10 Pro Distraction Blocker State Machine
- **`BlockerPhase`:** `"IDLE" | "SOFT_WARNING" | "HARD_CUTOFF" | "UNLOCKED_DONE" | "BYPASSED" | "OFF_DAY"`
- **`EMERGENCY_BYPASS_PHRASE`:** `"I confirm emergency blocker bypass for today's study session"` (60 chars, >= 30 chars, neutral non-guilt phrasing).
- **Precedence rules in `evaluate_blocker_tick(pool, today, now_time, is_buffer_off, running_processes_override)`:**
  1. If `session.status == DONE` → `phase = "UNLOCKED_DONE"`, `lock_active = false`, `deadline_triggered` preserved. Cleanly remove `hosts` marker block if previously applied.
  2. Else if `has_blocker_bypass_for_date(pool, today)` → `phase = "BYPASSED"`, `lock_active = false`. Cleanly remove `hosts` marker block if previously applied.
  3. Else if `is_buffer_off` or `session.status == SKIPPED` or `!config.enabled` → `phase = "OFF_DAY"` (when `is_buffer_off`) or `"IDLE"`, `lock_active = false`.
  4. Else if `now_time >= deadline_time` (default `20:00`) and `session.status IN ('PENDING', 'IN_PROGRESS')`:
     - Set `sessions.deadline_triggered = 1` in SQLite.
     - `phase = "HARD_CUTOFF"`, `lock_active = true`.
     - Match running processes case-insensitively against `blocked_processes` MINUS `allowed_processes`.
     - If `config.dry_run == true`: populate `would_block_processes` (NEVER spawn `taskkill` and NEVER edit `hosts`).
     - If `config.dry_run == false`: terminate matched processes via Windows 10 Pro `taskkill /F /IM <name>` (with `CREATE_NO_WINDOW`) and record `blocked_actions_taken`. If `hosts_block_enabled`, attempt reversible `# BEGIN UFPI-STUDY-TRACKER-BLOCK` .. `# END UFPI-STUDY-TRACKER-BLOCK` write; if permission denied, set `hosts_elevation_required = true` without crashing.
  5. Else if `now_time >= soft_warning_time` (default `19:00`) and `session.status == PENDING`:
     - `phase = "SOFT_WARNING"`, `lock_active = false`. Non-blocking warning banner + native notification signal.
  6. Else: `phase = "IDLE"`, `lock_active = false`.
- **Emergency Bypass (`record_emergency_bypass`):**
  - Validates `confirmation_phrase.trim().chars().count() >= 30` AND exact match to `EMERGENCY_BYPASS_PHRASE`.
  - Sets `sessions.bypass_used = 1` in SQLite.
  - Inserts timestamped row in `blocker_bypass_audit`.
  - Returns `BlockerBypassResult { session, audit_entry, blocker_status }` with `phase = "BYPASSED"`.

## 5. Samsung Galaxy A36 Local LAN Sync HTTP Contract
- **Server:** Lightweight local-only HTTP/1.1 server built on `tokio::net::TcpListener`, bound to configured LAN IP/interface (or `127.0.0.1:0` in tests).
- **Pairing Authentication:** Every endpoint requires either `Authorization: Bearer <pairing_token>` or `X-Pairing-Token: <pairing_token>` compared in constant time. Missing/empty/invalid token returns `401 Unauthorized` with `{"error":"unauthorized"}`.
- **Immutable A36 Allowlist (`A36_REQUIRED_ALLOWLIST`):**
  `["emergency_calls", "phone_sms", "alarms", "camera_timelapse"]`
- **Maximum LAN attachment size (`LAN_ATTACHMENT_MAX_BYTES`):** `10485760` bytes (10 MiB decoded).
- **Endpoints:**
  1. **`GET /sync/state`** (`200 OK`):
     ```json
     {
       "date": "2026-12-21",
       "course": "CEM/CT024",
       "mode": "FULL",
       "status": "IN_PROGRESS",
       "deadline_time": "20:00",
       "soft_warning_time": "19:00",
       "lock_active": true,
       "allowlist": ["emergency_calls", "phone_sms", "alarms", "camera_timelapse"],
       "device_target": "Samsung Galaxy A36",
       "offline_fallback_policy": "enforce_last_synced_deadline_time",
       "synced_at": "2026-12-21T19:30:00Z"
     }
     ```
     - `lock_active`: `true` iff `status == "IN_PROGRESS"` OR `blocker_phase == "HARD_CUTOFF"` (always `false` when `DONE`, `OFF_DAY`, `BYPASSED`, or `PENDING` before `deadline_time`).
  2. **`POST /sync/attachment`** (`201 Created`):
     - Body: `{ date?: string, filename: string, mime_type: string, data_base64: string, source_device?: string }`.
     - Accepts strictly `image/png`, `image/jpeg`, `image/webp` ONLY (`400` otherwise).
     - Rejects decoded payload `> 10 * 1024 * 1024` bytes (`413 Payload Too Large`).
     - Rejects path traversal (`..`, `/`, `\`, null bytes) via canonical `<app_data_dir>/attachments/<date>/` confinement (`400 Bad Request`).
     - Registers attachment on today's `sessions.attached_images` AND inserts into `lan_sync_inbox`.
     - Returns `{ ok: true, inbox_item: LanInboxItem, session_date: string, total_attachments: number }`.
  3. **`POST /sync/heartbeat`** (`200 OK`):
     - Body: `{ device_name?: string }` (empty JSON `{}` allowed).
     - Updates `lan_sync_config.last_heartbeat_at`, `last_client_ip`, and optional `device_name`.
     - Returns `{ ok: true, last_heartbeat_at, device_name, server_time }`.
- **Offline fallback:** If the Galaxy A36 loses Wi-Fi connectivity, the mobile client enforces the last-synced `deadline_time` and `allowlist` locally.

## 6. Exact IPC Contract (27 Commands)
> Tauri v2 maps JS camelCase invoke keys to Rust snake_case param names. All JSON struct fields use `snake_case`.

| # | Command Name | Rust Params | JS `invoke` Args | Return Type |
| --- | --- | --- | --- | --- |
| 1 | `get_today_context` | `override_date: Option<String>` | `{ overrideDate?: string }` | `TodayContext` |
| 2 | `set_session_mode` | `mode: SessionMode` | `{ mode: SessionMode }` | `SessionRecord` |
| 3 | `start_session` | *(none)* | `{}` | `SessionRecord` |
| 4 | `update_session_timer` | `actual_minutes: i64` | `{ actualMinutes: number }` | `SessionRecord` |
| 5 | `save_session_draft` | `payload: SaveDraftPayload` | `{ payload: SaveDraftPayload }` | `SessionRecord` |
| 6 | `mark_session_done` | `payload: MarkDonePayload` | `{ payload: MarkDonePayload }` | `SessionRecord` |
| 7 | `save_session_image` | `payload: SaveImagePayload` | `{ payload: SaveImagePayload }` | `SessionRecord` |
| 8 | `remove_session_image` | `payload: RemoveImagePayload` | `{ payload: RemoveImagePayload }` | `SessionRecord` |
| 9 | `read_attachment_data_url` | `stored_path: String` | `{ storedPath: string }` | `string` |
| 10 | `get_archive_sessions` | *(none)* | `{}` | `SessionRecord[]` |
| 11 | `get_weekly_schedule` | *(none)* | `{}` | `ScheduleEntry[]` |
| 12 | `update_weekly_schedule` | `entries: Vec<ScheduleEntry>` | `{ entries: ScheduleEntry[] }` | `ScheduleEntry[]` |
| 13 | `export_sessions_json` | *(none)* | `{}` | `ExportResult` |
| 14 | `export_sessions_markdown` | *(none)* | `{}` | `ExportResult` |
| 15 | `ai_feynman_gate_run` | `payload: FeynmanGateRunPayload` | `{ payload: FeynmanGateRunPayload }` | `FeynmanGateResult` |
| 16 | `get_ai_provider_config` | *(none)* | `{}` | `AiProviderConfigView` |
| 17 | `update_ai_provider_config` | `config: AiProviderConfigInput` | `{ config: AiProviderConfigInput }` | `AiProviderConfigView` |
| 18 | `deadline_blocker_arm` | `payload: Option<BlockerArmPayload>` | `{ payload?: BlockerArmPayload }` | `BlockerStatus` |
| 19 | `deadline_blocker_status` | *(none)* | `{}` | `BlockerStatus` |
| 20 | `deadline_blocker_update_config` | `config: BlockerConfigInput` | `{ config: BlockerConfigInput }` | `BlockerConfig` |
| 21 | `deadline_blocker_bypass` | `payload: BlockerBypassPayload` | `{ payload: BlockerBypassPayload }` | `BlockerBypassResult` |
| 22 | `deadline_blocker_audit_log` | *(none)* | `{}` | `BlockerBypassAuditEntry[]` |
| 23 | `lan_sync_start` | `payload: Option<LanSyncStartPayload>` | `{ payload?: LanSyncStartPayload }` | `LanSyncStatus` |
| 24 | `lan_sync_stop` | *(none)* | `{}` | `LanSyncStatus` |
| 25 | `lan_sync_status` | *(none)* | `{}` | `LanSyncStatus` |
| 26 | `lan_sync_rotate_token` | *(none)* | `{}` | `LanSyncStatus` |
| 27 | `lan_sync_inbox_list` | *(none)* | `{}` | `LanInboxItem[]` |

## 7. Locked Rust Public Library Signatures (for `r3` & `q3` parity)
- `ufpi_study_tracker_lib::models`:
  - Constants: `EMERGENCY_BYPASS_PHRASE: &str`, `A36_REQUIRED_ALLOWLIST: [&str; 4]`, `LAN_ATTACHMENT_MAX_BYTES: usize` (`10 * 1024 * 1024`).
  - Types: `BlockerPhase` (`Idle`, `SoftWarning`, `HardCutoff`, `UnlockedDone`, `Bypassed`, `OffDay`), `BlockerConfig`, `BlockerConfigInput`, `BlockerArmPayload`, `BlockerStatus`, `BlockerBypassPayload`, `BlockerBypassAuditEntry`, `BlockerBypassResult`, `LanSyncStartPayload`, `LanInboxItem`, `LanSyncStatus`, `LanSyncStatePayload`.
- `ufpi_study_tracker_lib::db`:
  - `pub const MIGRATION_004_SQL: &str`
  - `get_blocker_config`, `update_blocker_config`, `insert_blocker_bypass_audit`, `get_blocker_bypass_audit_log`, `has_blocker_bypass_for_date`, `get_lan_sync_config`, `update_lan_sync_config`, `record_lan_heartbeat`, `insert_lan_inbox_item`, `get_lan_inbox_items`.
- `ufpi_study_tracker_lib::blocker`:
  - `pub fn is_valid_hhmm(value: &str) -> bool`
  - `pub async fn evaluate_blocker_tick(pool: &SqlitePool, today: NaiveDate, now_time: NaiveTime, is_buffer_off: bool, running_processes_override: Option<Vec<String>>) -> Result<BlockerStatus, AppError>`
  - `pub async fn record_emergency_bypass(pool: &SqlitePool, today: NaiveDate, payload: &BlockerBypassPayload) -> Result<BlockerBypassResult, AppError>`
- `ufpi_study_tracker_lib::lan_sync`:
  - `pub struct LanSyncServerHandle` with `pub fn bound_addr(&self) -> SocketAddr`, `pub fn pairing_token(&self) -> &str`, `pub async fn shutdown(self)`
  - `pub async fn start_lan_sync_server(pool: SqlitePool, app_data_dir: PathBuf, bind_addr: SocketAddr, pairing_token: String, date_override: Arc<Mutex<Option<NaiveDate>>>) -> Result<LanSyncServerHandle, AppError>`
  - `pub fn build_pairing_payload_json(local_ip: &str, port: u16, pairing_token: &str, device_name: &str) -> String`
  - `pub fn generate_pairing_token() -> String`
