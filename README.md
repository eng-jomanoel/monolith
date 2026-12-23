# Monolith

Local-first study tracker for UFPI Mechanical Engineering **2027.1** break recovery (**2027-01-04 – 2027-03-08**).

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
  - `RE_ENTRY` (15 min) — a short return after a missed day. The first study day starts fresh. You can switch to `FULL`.

### Default Weekly Schedule (Editable in Settings)
| Day | Code | Focus |
| --- | --- | --- |
| Mon | `CEM/CT024` | Resistência dos Materiais I |
| Tue | `CEM/CT024` | Resistência dos Materiais I - reforço e exercícios |
| Wed | `CEM/CT031` | Mecânica dos Fluidos I |
| Thu | `CEM/CT032` | Conformação Mecânica |
| Fri | `MOCK` | Simulados rotativos e análise de erros |
| Sat | `BUFFER` | Recuperação opcional |
| Sun | `RESET` | Planejamento breve e descanso |

### Preparação para 04/01/2027

Descanse até **03/01 inclusive**. Em 04/01, abra **Today** e confira Resistência dos Materiais I. A terça usa o mesmo código para recuperar o último exercício da segunda. Comece com uma questão e anote o próximo passo. Mantenha os tempos configurados e use `FLOOR` ou `RE_ENTRY` quando precisar. Aumente a carga apenas se o ritmo for sustentável. CAD, SolidWorks, CNC e carreira são opcionais.

**Instalações existentes** preservam a agenda salva. Antes da primeira terça, com o aplicativo fechado, faça uma cópia da pasta `%APPDATA%\br.ufpi.study-tracker`. Abra **Settings → Weekly Schedule**, compare os sete dias com a tabela e ajuste só os campos desejados. Na terça, substitua `CAD/CAREER` por `CEM/CT024` e atualize o nome. Clique em **Save Schedule**, aguarde a confirmação e reabra Settings para conferir. Uma sessão já criada mantém o código original. Não apague a base nem reinstale para mudar a agenda.

Durante o plano, sábado e domingo ficam sem prazo obrigatório. O sábado pode sugerir uma matéria perdida, sem criar dívida. Domingo e **08/03** começam em `FLOOR` para planejamento e revisão leve, respectivamente. As aulas começam em **09/03**.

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

**0.4.2 is a local test candidate** on `stabilize/jan-04-2027`. The download links below point to the earlier tagged build.

**Upgrading Android?** Keep the existing app installed. The 0.4.2 local debug APK uses a different signing certificate from the published `v0.4.1-test` APK. Install **Monolith A36 Preview** alongside it and pair Preview separately. The original app retains its local history. Preview has its own storage and sends uploads to the same desktop session.

For same-signer updates, follow the [APK compatibility checks in BUILD.md](BUILD.md#keeping-an-older-a36-installation) before installing. The Windows candidate keeps the existing application identity and database location. Back up the closed app’s data and attachments before upgrading.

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

Run the automated verification gate in Windows PowerShell. See [BUILD.md](BUILD.md) for the separate native installer and APK builds.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify/phase4-gate.ps1
```

This runs:
- Desktop Rust tests (`cargo test`) and `cargo check --all-targets`
- Desktop TypeScript check (`npm.cmd run typecheck`), Vitest (`npm.cmd test`), and Vite build (`npm.cmd run build`)
- GitHub Actions YAML validation (`python scripts/verify/validate-workflow.py`)
- Mobile TypeScript check, Vitest, and Vite build mirroring assets into `mobile/android/app/src/main/assets/www/`

## Acceptance status

The January schedule regression gate passed all 103 tests across Rust (34), desktop (42), and mobile (27). In an isolated Windows profile seeded with the old schedule, all seven rows matched the January defaults after Save Schedule and a restart. The offline study test covers restart, manual completion, archive exports, a short session, and next-week re-entry.

Isolated Windows installation and upgrade checks passed. On an Android 9 emulator, a same-signer update from version code 4 to 5 retained test data. Preview also launched alongside the historical APK.

**Galaxy A36 — validação física pendente.** Use uma versão compatível com a assinatura instalada ou a [Preview separada](BUILD.md#keeping-an-older-a36-installation). Não desinstale a versão que contém dados. Na mesma rede Wi-Fi, inicie a sincronização LAN no desktop, pareie pelo endereço e token e confira o heartbeat. Desligue o Wi-Fi do telefone, reabra o companion e confira o prazo em cache ou o descanso do dia. Reconecte, confirme o novo heartbeat e envie uma foto de teste. Confira uma única cópia na caixa de entrada do desktop. Versões antigas precisam sincronizar novamente após a meia-noite para receber a dispensa do dia.
