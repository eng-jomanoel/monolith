# UFPI 2027.1 Study Tracker — Phase 1 Locked Contract

> **Status:** LOCKED before parallel swarm edits (`r1`, `u1`, `q1`).
> Changes require coordinator approval across all lanes.

## January 2027 revision

Use the [current schedule and upgrade instructions](../README.md#default-weekly-schedule-editable-in-settings) for `2027-01-04` through `2027-03-08`. The original schedule and SQL below document migration 002 for compatibility.

## 1. Scope & Hard Negatives
- **Phase 1 ONLY:** Desktop Core State Engine + Journal (Tauri v2, Rust backend, minimal vanilla HTML/CSS/TypeScript frontend, SQLite via `tauri-plugin-sql` with Rust migrations).
- **Term window:** `2026-12-21` to `2027-03-08` (UFPI Mechanical Engineering 2027.1 break recovery).
- **Zero rollover debt, zero backlog queue:** every calendar day (`YYYY-MM-DD`, local time) is independent.
- **Explicit stubs only:** Phase 2 (AI Feynman Gate) and Phase 3 (Windows 10 Pro 20:00 blocker, LAN sync) MUST NOT be implemented beyond stub commands returning structured `NOT_IMPLEMENTED` metadata.
- **Hard negatives (strictly forbidden anywhere in code/copy/dependencies):**
  - No React, Next.js, Vue, Svelte, or UI component frameworks.
  - No cloud services, telemetry, or external CDN URLs (`https://` in `<script>` / `<link>`).
  - No XP, streaks, badges, leaderboards, gamification, or guilt copy.
  - No physical agenda / paper / notebook metaphors.
  - No CNC projects.
  - No A12 references.

## 2. File Ownership (No Cross-Lane Edits)
- **`r1` (Rust/Backend):** `src-tauri/**` only.
- **`u1` (Frontend/UI):** `src/**` (excluding `src/types/contract.ts` and `*.test.ts`) and `index.html`.
- **`q1` (Verification):** `tests/**` (and `vitest.config.ts` if needed).
- **Coordinator-locked:** `docs/PHASE1_CONTRACT.md`, `src/types/contract.ts`, `src-tauri/migrations/*.sql`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `.gitignore`.

## 3. Canonical Enums & Constants
- **`SessionStatus`:** `"PENDING" | "IN_PROGRESS" | "DONE" | "SKIPPED"`
- **`SessionMode`:** `"FULL" | "FLOOR" | "RE_ENTRY"`
  - `FULL` → `target_minutes = 90`
  - `FLOOR` → `target_minutes = 15`
  - `RE_ENTRY` → `target_minutes = 15`
- **`ReportSyntax`:** `"typst" | "latex" | "plain"` (default `"typst"`)
- **`AiVerdict`:** `"NOT_RUN"` (Phase 2 stub column default)

## 4. Default Weekly Schedule (ISO Weekday: 1 = Mon .. 7 = Sun)
| Weekday | `course_code` | `course_label` |
| --- | --- | --- |
| 1 (Mon) | `CEM/CT024` | `Resistência dos Materiais I` |
| 2 (Tue) | `CAD/CAREER` | `SOLIDWORKS / Job Applications` |
| 3 (Wed) | `CEM/CT031` | `Mecânica dos Fluidos I` |
| 4 (Thu) | `CEM/CT032` | `Processos de Conformação Mecânica` |
| 5 (Fri) | `MOCK` | `Rotating Timed Mock Exam` |
| 6 (Sat) | `BUFFER` | `Buffer Day` (Off if Mon–Fri all `DONE`; otherwise 15-min `FLOOR` on first missed weekday) |
| 7 (Sun) | `RESET` | `Confirm next week's 3 problem pointers` |

## 5. SQLite Schema (Registered via Rust Migrations)
Database path identifier: `sqlite:study_tracker.db` (resolved inside Tauri `app_config_dir`).

### `001_init_sessions.sql`
```sql
CREATE TABLE IF NOT EXISTS sessions (
  date TEXT PRIMARY KEY,
  course TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  target_minutes INTEGER NOT NULL,
  actual_minutes INTEGER DEFAULT 0,
  report_syntax TEXT DEFAULT 'typst',
  report_text TEXT DEFAULT '',
  attached_images TEXT DEFAULT '[]',
  next_problem_pointer TEXT DEFAULT '',
  ai_verdict TEXT DEFAULT 'NOT_RUN',
  ai_feedback TEXT DEFAULT '',
  deadline_triggered INTEGER DEFAULT 0,
  bypass_used INTEGER DEFAULT 0
);
```

### `002_settings.sql`
```sql
CREATE TABLE IF NOT EXISTS weekly_schedule (
  weekday INTEGER PRIMARY KEY CHECK (weekday >= 1 AND weekday <= 7),
  course_code TEXT NOT NULL,
  course_label TEXT NOT NULL
);
INSERT OR IGNORE INTO weekly_schedule (weekday, course_code, course_label) VALUES
  (1, 'CEM/CT024', 'Resistência dos Materiais I'),
  (2, 'CAD/CAREER', 'SOLIDWORKS / Job Applications'),
  (3, 'CEM/CT031', 'Mecânica dos Fluidos I'),
  (4, 'CEM/CT032', 'Processos de Conformação Mecânica'),
  (5, 'MOCK', 'Rotating Timed Mock Exam'),
  (6, 'BUFFER', 'Buffer Day'),
  (7, 'RESET', 'Confirm next week''s 3 problem pointers');
```

## 6. Rust-Owned State Machine Rules
1. **Calendar Independence:** Each `YYYY-MM-DD` date is independent. No rollover debt, no backlog queue.
2. **Auto-Archive Past Non-DONE Dates:** On `get_today_context`, every existing row with `date < today` and `status IN ('PENDING', 'IN_PROGRESS')` is updated to `status = 'SKIPPED'`.
3. **RE_ENTRY Auto-Selection:** When creating today's session row (not already in DB):
   - If there is at least one prior session row in DB (`date < today`), AND yesterday (`today - 1`) is NOT `DONE`, AND yesterday was NOT an earned-OFF Saturday (a Saturday where Mon–Fri of that week were all `DONE`):
     - Auto-select `mode = "RE_ENTRY"`, `target_minutes = 15`, `re_entry_auto_selected = true` on today's scheduled course with zero makeup work.
   - Day 1 (no prior sessions in DB) defaults to `mode = "FULL"`, `target_minutes = 90` (except Saturday `BUFFER` which defaults to `15`).
   - While today's status is `PENDING` or `IN_PROGRESS`, user may manually upgrade `RE_ENTRY` → `FULL` (90 min) or switch to `FLOOR` (15 min) via `set_session_mode`.
4. **Saturday `BUFFER` Rule:**
   - Inspect Mon–Fri of today's ISO week (`today - 5` through `today - 1`).
   - If all 5 weekdays exist and have `status = 'DONE'`: `is_buffer_off = true`, `course = "BUFFER"`, `mode = "FLOOR"`, `target_minutes = 15`, `buffer_source_weekday = null`.
   - Otherwise: pick the earliest missed weekday (`1..=5`), set `course` to that weekday's scheduled `course_code`, `buffer_source_weekday = weekday`, `target_minutes = 15`, and `mode = "RE_ENTRY"` if Friday was missed (unless already overridden), else `"FLOOR"`.
5. **Bookmark Lookup:** `last_bookmark` is the most recent row with `date < today`, `course = today.course`, and `TRIM(next_problem_pointer) != ''` (returning `{ date, course, next_problem_pointer } | null`).
6. **`mark_session_done` Guard:**
   - MUST reject if `next_problem_pointer.trim()` is empty.
   - MUST reject if `payload.date != today`.
   - MUST reject if today's session is already `DONE` or `SKIPPED`.
7. **Terminal States:** `DONE` and `SKIPPED` are immutable terminal states. No backward transitions allowed.

## 7. Exact IPC Contract (17 Commands)
> Tauri v2 automatically converts JS camelCase invoke argument keys to Rust snake_case parameter names. All JSON payload/response struct fields use `snake_case`.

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
| 15 | `phase2_run_feynman_gate` | `date: String` | `{ date: string }` | `StubResponse` |
| 16 | `phase3_check_deadline_blocker` | *(none)* | `{}` | `StubResponse` |
| 17 | `phase3_lan_sync_status` | *(none)* | `{}` | `StubResponse` |

### JSON Shapes (`snake_case`)
- `AttachedImage`: `{ filename: string; stored_path: string; mime_type: string; size_bytes: number; created_at: string }`
- `SessionRecord`: `{ date, course, mode, status, target_minutes, actual_minutes, report_syntax, report_text, attached_images: AttachedImage[], next_problem_pointer, ai_verdict, ai_feedback, deadline_triggered: number, bypass_used: number }`
  - *Note:* In SQLite, `attached_images` is stored as a JSON string (`'[]'`). Rust serializes/deserializes it to `Vec<AttachedImage>` across IPC.
- `BookmarkInfo`: `{ date: string; course: string; next_problem_pointer: string }`
- `ScheduleEntry`: `{ weekday: number; course_code: string; course_label: string }`
- `TodayContext`: `{ session: SessionRecord; scheduled_label: string; weekday: number; last_bookmark: BookmarkInfo | null; auto_archived_dates: string[]; re_entry_auto_selected: boolean; is_buffer_off: boolean; buffer_source_weekday: number | null; term_start: string; term_end: string }`
- `SaveDraftPayload`: `{ date: string; report_syntax: ReportSyntax; report_text: string; next_problem_pointer: string }`
- `MarkDonePayload`: `{ date: string; actual_minutes: number; report_syntax: ReportSyntax; report_text: string; next_problem_pointer: string }`
- `SaveImagePayload`: `{ date: string; filename: string; mime_type: string; data_base64: string }`
- `RemoveImagePayload`: `{ date: string; stored_path: string }`
- `ExportResult`: `{ file_path: string; format: "json" | "markdown"; session_count: number; exported_at: string }`
- `StubResponse`: `{ phase: 2 | 3; feature: string; status: "NOT_IMPLEMENTED"; message: string }`
