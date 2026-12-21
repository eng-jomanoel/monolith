# Monolith

Local-first study tracker for UFPI Mechanical Engineering **2027.1** break recovery (**2026-12-21 – 2027-03-08**).

Built as a stark monochrome dark-mode **Windows 10 Pro** desktop app (**Tauri v2**, Rust, SQLite, vanilla HTML/CSS/TypeScript) paired over local Wi-Fi with a **Samsung Galaxy A36** Android companion app. Every calendar day is independent with zero rollover debt and zero backlog queue.

---

## Core Design

- **Zero gamification, zero cloud:** no external backend, no CDNs, no XP, no streaks, no leaderboards, no guilt copy.
- **Monochrome dark palette:** `#000000` base, `#0c0d10` / `#14161a` surfaces, `#262a30` borders, `#e6e8eb` / `#9aa0a6` text, restrained status accents (`#6b8afd` active/info, `#4f9d69` pass/done, `#c99a2e` retry/warning, `#c94a4a` error/hard cutoff).
- **Strict offline CSP** on desktop (`default-src 'self'`); Android assets served locally via `WebViewAssetLoader` (`https://appassets.androidplatform.net/assets/www/index.html`).
- **Rust owns all state transitions**; past open sessions auto-archive to `SKIPPED`.

### Session States & Modes
- **States:** `PENDING`, `IN_PROGRESS`, `DONE`, `SKIPPED` (`DONE` and `SKIPPED` are immutable terminal states).
- **Modes:**
  - `FULL` (90 min) — closed-book problem set, error log, and report.
  - `FLOOR` (15 min) — low-energy minimum (1 worked example or formula sheet).
  - `RE_ENTRY` (15 min) — auto-selected when the prior calendar day was not `DONE` (except after an earned-off Saturday); manual upgrade to `FULL` allowed.

### Default Weekly Schedule (Editable in Settings)
| Day | Code | Focus |
| --- | --- | --- |
| Mon | `CEM/CT024` | Resistência dos Materiais I |
| Tue | `CAD/CAREER` | SOLIDWORKS / Job Applications |
| Wed | `CEM/CT031` | Mecânica dos Fluidos I |
| Thu | `CEM/CT032` | Processos de Conformação Mecânica |
| Fri | `MOCK` | Rotating Timed Mock Exam |
| Sat | `BUFFER` | Off if Mon–Fri are all `DONE`; otherwise 15-min `FLOOR` on first missed weekday |
| Sun | `RESET` | Confirm next week's 3 problem pointers |

---

## Features by Phase

1. **Phase 1 — Core State Engine & Journal (`docs/PHASE1_CONTRACT.md`)**
   - Today-first layout with bookmark card (`next_problem_pointer`), monospace countdown timer (`90:00`/`15:00`) with hard-stop alert, `typst` / `latex` / `plain` report editor with local KaTeX live preview, local image attachments (`<app_data_dir>/attachments/<date>/`), hidden-by-default read-only Archive tab, and one-click JSON/Markdown export.
2. **Phase 2 — AI Feynman Gate & Monochrome Theme (`docs/PHASE2_CONTRACT.md`)**
   - Evaluates session notes and attached images via configurable `ollama`, `openai_compatible`, or `deterministic_local` providers with strict timeouts and non-deadlocking `UNAVAILABLE` fallback.
   - Soft, non-blocking syntax notes (LaTeX/Typst); authoritative concept gate (`PASS` / `RETRY` with follow-up Q&A loop and lower bar for `FLOOR` / `RE_ENTRY`).
   - Explicit recorded manual override (`bypass_used = 1`) available; emits one optional plain copyable `@eng.jomanoel` draft line on `PASS` (never auto-posted).
3. **Phase 3 — Windows 10 Pro Blocker & Galaxy A36 LAN Sync (`docs/PHASE3_CONTRACT.md`)**
   - **Blocker:** `19:00` soft warning banner + notification, `20:00` hard cutoff (`deadline_triggered = 1`) with dry-run mode, `tasklist`/`taskkill` polling protecting study apps, optional guarded `hosts` marker block, automatic lift on `DONE`, and high-friction 60-character emergency bypass logged to SQLite (`blocker_bypass_audit`).
   - **LAN Sync Server:** local HTTP/1.1 server (`GET /sync/state`, `POST /sync/attachment`, `POST /sync/heartbeat`) protected by constant-time pairing token auth (`Authorization: Bearer` / `X-Pairing-Token`), 10 MiB PNG/JPEG/WEBP attachment cap, and canonical path-traversal checks.
4. **Phase 4 — Samsung Galaxy A36 Companion App & Release CI (`docs/PHASE4_CONTRACT.md`)**
   - Pairing via LAN `host:port` + token (or pasted desktop QR payload JSON), periodic state polling, and local offline fallback enforcing the last-synced `deadline_time`.
   - Always-accessible Android allowlist: **Emergency Calls / Phone / SMS**, **Alarms**, **Camera Photo → PC** (`POST /sync/attachment`), and **Timelapse Recorder** guidance (`Movies/MonolithReels/`, keep-screen-on and orientation lock for `@eng.jomanoel` reels).
   - Automated **GitHub Actions** workflow (`.github/workflows/build-release.yml`) building both Windows NSIS `.exe` and Android `.apk` on `v*` tag pushes and manual `workflow_dispatch`.

---

## Downloads & Builds

- **Latest test release (`v0.4.1-test`):** [GitHub Releases](https://github.com/eng-jomanoel/monolith/releases/tag/v0.4.1-test)
  - Windows 10 Pro installer: `monolith-windows-x64-v0.4.1-test-setup.exe`
  - Samsung Galaxy A36 APK: `monolith-galaxy-a36-v0.4.1-test-debug.apk`
- **CI workflow runs:** [Build & Release (Windows + Galaxy A36)](https://github.com/eng-jomanoel/monolith/actions/workflows/build-release.yml)
- **Local build instructions:** see [BUILD.md](BUILD.md).

---

## Repository Layout

```text
.
├── .github/workflows/build-release.yml   # Windows .exe + Android .apk release CI
├── docs/                                 # Locked Phase 1–4 contracts
├── mobile/                               # Samsung Galaxy A36 web UI + Java 17 Android app
│   ├── android/                          # Gradle APK project (WebViewAssetLoader)
│   └── src/                              # Pairing, offline lock engine, LAN client, tests
├── scripts/verify/                       # phase3-gate.ps1, phase4-gate.ps1, validate-workflow.py
├── src/                                  # Desktop vanilla HTML/CSS/TS UI
├── src-tauri/                            # Rust backend, SQLite migrations 001–004, tests
├── tests/                                # Desktop Vitest suites (schema, IPC, theme, CSP)
└── BUILD.md                              # Local build & release instructions
```

---

## Verification

Run all local checks on Windows PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify/phase4-gate.ps1
```

This runs:
- Desktop Rust tests (`cargo test`) and `cargo check --all-targets`
- Desktop TypeScript check (`npm.cmd run typecheck`), Vitest (`npm.cmd test`), and Vite build (`npm.cmd run build`)
- GitHub Actions YAML validation (`python scripts/verify/validate-workflow.py`)
- Mobile TypeScript check, Vitest, and Vite build mirroring assets into `mobile/android/app/src/main/assets/www/`

## License & Status

Personal study tool for local use. Current active branch: `feat/phase4-a36-ci` (`v0.4.1-test`).
