# UFPI 2027.1 Study Tracker — Phase 2 Locked Contract

> **Status:** LOCKED before parallel swarm edits (`r2`, `u2`, `q2`).
> **Base branch:** `feat/phase1-integration` (`ed330e5`)
> **Integration branch:** `feat/phase2-feynman-gate` (never push directly to `main`).

## 1. Scope & Hard Negatives
- **Phase 2 ONLY:** AI Feynman Gate (local/API provider client, strict timeout, non-deadlocking fallback, multimodal local image loader, optional `@eng.jomanoel` draft line) + stark monochrome dark theme replacing Solarized Dark.
- **Phase 3 stays STUBS ONLY:** `deadline_blocker_arm` and `lan_sync_start` (Windows 10 Pro 20:00 blocker and Samsung Galaxy A36 LAN sync) MUST return `NOT_IMPLEMENTED` metadata only.
- **Hard negatives (strictly forbidden across code/copy/dependencies):**
  - No React, Next.js, Vue, Svelte, or `rusqlite`.
  - No external CDN URLs (`https://` in `<script>` / `<link>`); strict CSP preserved in `src-tauri/tauri.conf.json`.
  - No XP, streaks, badges, leaderboards, gamification, guilt/shame/lazy copy.
  - No physical agenda / paper / notebook metaphors.
  - No CNC projects, no A12 references.
  - No auto-posting to Instagram; `@eng.jomanoel` draft line is plain copyable text only and never gates session completion.

## 2. File Ownership (No Cross-Lane Edits)
- **Coordinator (Contract Lock only):** `docs/PHASE2_CONTRACT.md`, `src/types/contract.ts`, `src-tauri/migrations/003_ai_provider_config.sql`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`.
- **`r2` (Rust/Backend):** `src-tauri/src/**` ONLY.
- **`u2` (Frontend/UI):** `src/**` (excluding `src/types/contract.ts` and `*.test.ts`) ONLY.
- **`q2` (Verification):** `src-tauri/tests/**`, `tests/**`, `scripts/verify/**` ONLY.

## 3. Monochrome Dark Visual Palette (Replaces Solarized Dark)
Solarized Dark is **removed completely** from the active UI.

### Required Tokens (`src/styles/theme.css`)
| Role | Hex |
| --- | --- |
| Base background | `#000000` |
| Elevated surface 1 | `#0c0d10` |
| Elevated surface 2 | `#14161a` |
| Border | `#262a30` |
| Primary text | `#e6e8eb` |
| Secondary text | `#9aa0a6` |
| Active / info accent | `#6b8afd` |
| PASS / DONE accent | `#4f9d69` |
| RETRY / IN_PROGRESS / syntax warning accent | `#c99a2e` |
| Error / hard stop accent | `#c94a4a` |

### Banned Solarized Tokens (Must NOT appear anywhere in `src/**`)
`#002b36`, `#073642`, `#586e75`, `#657b83`, `#839496`, `#93a1a1`, `#268bd2`, `#2aa198`, `#859900`, `#b58900`, `#cb4b16`, `#dc322f`, `#0a222b`, `#0d3d4a`, `#14505e`, `#002129`, `#001f27`, `#001a21`, `#04323e`, `#061419`, `#041d20`, `#08394f`, `#0d4b67`, and the word `solarized`.

## 4. Canonical Enums & Constants
- **`SessionStatus`:** `"PENDING" | "IN_PROGRESS" | "DONE" | "SKIPPED"`
- **`SessionMode`:** `"FULL" | "FLOOR" | "RE_ENTRY"` (`FULL` = 90 min, `FLOOR` = 15 min, `RE_ENTRY` = 15 min)
- **`ReportSyntax`:** `"typst" | "latex" | "plain"` (default `"typst"`)
- **`AiVerdict`:** `"NOT_RUN" | "PASS" | "RETRY" | "UNAVAILABLE"`
- **`AiProviderKind`:** `"ollama" | "openai_compatible" | "deterministic_local"`

## 5. SQLite Migration 003 (`003_ai_provider_config.sql`)
```sql
CREATE TABLE IF NOT EXISTS ai_provider_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  provider_kind TEXT NOT NULL DEFAULT 'ollama',
  endpoint_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:11434',
  model TEXT NOT NULL DEFAULT 'qwen2.5:7b-instruct',
  timeout_ms INTEGER NOT NULL DEFAULT 25000,
  api_key TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1
);

INSERT OR IGNORE INTO ai_provider_config (
  id, provider_kind, endpoint_url, model, timeout_ms, api_key, enabled
) VALUES (
  1, 'ollama', 'http://127.0.0.1:11434', 'qwen2.5:7b-instruct', 25000, '', 1
);
```
The existing `sessions` table already contains `ai_verdict TEXT DEFAULT 'NOT_RUN'`, `ai_feedback TEXT DEFAULT ''`, `deadline_triggered INTEGER DEFAULT 0`, and `bypass_used INTEGER DEFAULT 0` — no alteration to `001_init_sessions.sql` or `002_settings.sql`.

## 6. Rubric JSON Schema & Feynman Gate Behavior
### LLM Structured Rubric Output
```json
{
  "verdict": "PASS" | "RETRY",
  "summary": "string",
  "missing_points": ["string"],
  "follow_up_questions": ["string"],
  "syntax_notes": ["string"],
  "ig_draft_line": "string | null"
}
```

### Gate Evaluation Rules
1. **Inputs:** Reads session `course`, `mode` (`FULL` | `FLOOR` | `RE_ENTRY`), `report_syntax` (`typst` | `latex` | `plain`), `report_text`, `follow_up_answers`, and attached local images inside `<app_data_dir>/attachments/<date>/`.
2. **Syntax check (soft, non-blocking):** Local syntax checker merges concise formatting notes with provider `syntax_notes`; syntax mistakes NEVER fail an otherwise sound engineering explanation.
3. **Concept gate (authoritative):** Evaluates sign conventions, boundary conditions, units, and key assumptions.
4. **`FLOOR` / `RE_ENTRY` mode:** Lower bar (2-sentence check OR 1 worked example/attached image).
5. **`RETRY` loop:** Keeps session in `IN_PROGRESS`. Blocks `mark_session_done` while `ai_verdict != "PASS"` unless `manual_gate_override == true` (which records `bypass_used = 1` and optional `override_reason` in `ai_feedback`). When `follow_up_answers` are submitted on retry, increment `attempt_number`, store `follow_up_qa`, and re-evaluate.
6. **Offline / timeout / provider failure fallback:** NEVER deadlocks. Returns `verdict: "UNAVAILABLE"`, `fallback_used: true`, `fallback_reason`, local `syntax_notes`, manual self-check checklist in `follow_up_questions`, `ig_draft_line: null`. Persists `ai_verdict = 'UNAVAILABLE'` and JSON `ai_feedback`.
7. **`@eng.jomanoel` draft output:** On `PASS` ONLY, emits one plain, copyable draft caption/bullet grounded strictly in the logged session (`ig_draft_line`). Never auto-posts, never gates completion. On `RETRY` or `UNAVAILABLE`, `ig_draft_line` is `null`.
8. **Multimodal image loading:** Only canonical files inside `<app_data_dir>/attachments/<date>/` may be loaded (reject `..`, null bytes, paths outside root, unsupported MIME/extensions). Cap at 6 images / 15 MiB total decoded size.

## 7. Exact IPC Contract (19 Commands)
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
| 18 | `deadline_blocker_arm` | *(none)* | `{}` | `StubResponse` |
| 19 | `lan_sync_start` | *(none)* | `{}` | `StubResponse` |

### Phase 2 JSON Shapes (`snake_case`)
- `FollowUpAnswer`: `{ question: string; answer: string }`
- `FeynmanGateRunPayload`: `{ date: string; report_syntax: ReportSyntax; report_text: string; follow_up_answers: FollowUpAnswer[] }`
- `FeynmanGateRubric`: `{ verdict: "PASS" | "RETRY"; summary: string; missing_points: string[]; follow_up_questions: string[]; syntax_notes: string[]; ig_draft_line: string | null }`
- `FeynmanGateFeedback`: `{ verdict: AiVerdict; summary: string; missing_points: string[]; follow_up_questions: string[]; syntax_notes: string[]; ig_draft_line: string | null; provider_kind: AiProviderKind; model: string; fallback_used: boolean; fallback_reason: string | null; attempt_number: number; follow_up_qa: FollowUpAnswer[]; evaluated_at: string; override_reason: string | null }`
- `FeynmanGateResult`: `{ session: SessionRecord; feedback: FeynmanGateFeedback }`
- `AiProviderConfigView`: `{ provider_kind: AiProviderKind; endpoint_url: string; model: string; timeout_ms: number; has_api_key: boolean; api_key_preview: string; enabled: boolean }`
- `AiProviderConfigInput`: `{ provider_kind: AiProviderKind; endpoint_url: string; model: string; timeout_ms: number; api_key?: string | null; clear_api_key?: boolean; enabled: boolean }`
- `MarkDonePayload`: `{ date: string; actual_minutes: number; report_syntax: ReportSyntax; report_text: string; next_problem_pointer: string; manual_gate_override?: boolean; override_reason?: string }`

## 8. Locked Rust Public Library Signatures (for `r2` & `q2` parity)
- `ufpi_study_tracker_lib::models`:
  - `AiVerdict` (`NotRun`, `Pass`, `Retry`, `Unavailable`)
  - `AiProviderKind` (`Ollama`, `OpenaiCompatible`, `DeterministicLocal`)
  - `AiProviderConfig`, `AiProviderConfigView`, `AiProviderConfigInput`
  - `FollowUpAnswer`, `FeynmanGateRunPayload`, `FeynmanGateRubric`, `FeynmanGateFeedback`, `FeynmanGateResult`
  - `MarkDonePayload` (with `#[serde(default)] pub manual_gate_override: bool` and `#[serde(default)] pub override_reason: String`)
- `ufpi_study_tracker_lib::attachments`:
  - `pub struct MultimodalImagePayload { pub filename: String, pub mime_type: String, pub data_base64: String, pub size_bytes: u64 }`
  - `pub fn load_multimodal_images(app_data_dir: &Path, date: &str, images: &[AttachedImage]) -> Result<Vec<MultimodalImagePayload>, AppError>`
- `ufpi_study_tracker_lib::feynman`:
  - `pub fn check_report_syntax(syntax: ReportSyntax, report_text: &str) -> Vec<String>`
  - `pub fn parse_rubric_response(raw_text: &str) -> Result<FeynmanGateRubric, AppError>`
  - `pub fn build_ig_draft_line(session: &SessionRecord, summary: &str, provider_draft: Option<&str>) -> String`
  - `pub async fn run_feynman_gate(pool: &SqlitePool, app_data_dir: &Path, today: NaiveDate, payload: &FeynmanGateRunPayload) -> Result<FeynmanGateResult, AppError>`
- `ufpi_study_tracker_lib::db`:
  - `pub const MIGRATION_003_SQL: &str`
  - `pub async fn get_ai_provider_config(pool: &SqlitePool) -> Result<AiProviderConfig, AppError>`
  - `pub async fn update_ai_provider_config(pool: &SqlitePool, input: &AiProviderConfigInput) -> Result<AiProviderConfig, AppError>`
- `ufpi_study_tracker_lib::stubs`:
  - `pub fn deadline_blocker_arm() -> StubResponse`
  - `pub fn lan_sync_start() -> StubResponse`
