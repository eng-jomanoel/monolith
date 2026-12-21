# Monolith (UFPI 2027.1 Study Tracker) — Phase 4 Locked Contract

> **Status:** LOCKED before parallel swarm edits (`m4`, `c4`, `q4`).
> **Remote repository:** `https://github.com/eng-jomanoel/monolith.git`
> **Base branch:** `feat/phase3-blocker-sync` (`f4719df`)
> **Integration branch:** `feat/phase4-a36-ci` (never force-push, never push directly to `main`).
> **Release tag:** `v0.4.0-test` (annotated, pushed ONLY after all local verification gates pass).

## 1. Scope & Hard Negatives
- **Phase 4:**
  1. **Samsung Galaxy A36** local-first Android companion app (`mobile/**`) consuming Phase 3 desktop LAN sync endpoints verbatim (zero breaking changes to desktop IPC).
  2. **GitHub Actions CI/CD** (`.github/workflows/build-release.yml`) auto-building Windows 10 Pro `.exe` (NSIS installer) and Galaxy A36 `.apk` (debug test build) on `v*` tags and `workflow_dispatch`, attaching both artifacts to GitHub Releases.
  3. **Remote push** of `feat/phase4-a36-ci` and annotated tag `v0.4.0-test` to `https://github.com/eng-jomanoel/monolith.git`.
- **Hard negatives (strictly forbidden across code/copy/dependencies):**
  - NO cloud backend, NO telemetry, NO external CDNs.
  - NO React, Next.js, Vue, Svelte, or UI frameworks.
  - NO XP, streaks, badges, leaderboards, gamification, guilt/shame/lazy copy.
  - NO Solarized Dark tokens (strictly preserve the 10-token monochrome dark palette below).
  - NO CNC references, NO Galaxy A12 / `a12` references (target phone is strictly **Samsung Galaxy A36**).
  - NEVER block emergency calls, Phone/SMS, or Alarms on Android.

## 2. File Ownership (No Cross-Lane Edits)
- **Coordinator (Contract Lock only):** `docs/PHASE4_CONTRACT.md`, `mobile/package.json`, `mobile/package-lock.json`, `mobile/tsconfig.json`, `mobile/vitest.config.ts`.
- **`m4` (Mobile / Galaxy A36):** `mobile/**` (excluding `mobile/package.json`, `mobile/package-lock.json`, `mobile/tsconfig.json`, `mobile/vitest.config.ts`, and `mobile/src/__tests__/**`).
- **`c4` (CI/CD & Packaging):** `.github/workflows/build-release.yml`, `BUILD.md`, and strictly desktop packaging assets if needed (`src-tauri/icons/icon.ico` BMP-DIB fix for NSIS, `src-tauri/tauri.conf.json` packaging tweaks only — NEVER alter CSP, `src-tauri/src/**`, `src-tauri/migrations/**`, or `src/**`).
- **`q4` (Verification):** `mobile/src/__tests__/**` and `scripts/verify/**`.

## 3. Monochrome Dark Palette (Matches Desktop Exactly)
Only these 10 hex tokens are permitted in `mobile/src/styles/theme.css` (and `color-mix(in srgb, ...)` derived from them):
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
| RETRY / warning accent | `#c99a2e` |
| Error / hard cutoff accent | `#c94a4a` |

## 4. Phase 3 Desktop LAN Sync Contract (Consumed Verbatim)
- **Auth headers:** `Authorization: Bearer <pairing_token>` AND `X-Pairing-Token: <pairing_token>`.
- **`POST http://<host>:<port>/sync/heartbeat`** → `{ device_name: "Samsung Galaxy A36" }` → `{ ok, last_heartbeat_at, device_name, server_time }`.
- **`GET http://<host>:<port>/sync/state`** → `LanSyncStatePayload`:
  `{ date, course, mode, status, deadline_time, soft_warning_time, lock_active, allowlist, device_target, offline_fallback_policy, synced_at }`.
- **`POST http://<host>:<port>/sync/attachment`** → `{ date, filename, mime_type, data_base64, source_device: "Samsung Galaxy A36" }` (strictly `image/png`, `image/jpeg`, `image/webp`, decoded size `<= 10485760` bytes / 10 MiB).

## 5. Samsung Galaxy A36 Mobile Architecture & Locked TypeScript Exports
- **Packaging:** Vanilla HTML/CSS/TS compiled via Vite into `mobile/dist` and mirrored to `mobile/android/app/src/main/assets/www/` inside a Java 17 Android Gradle APK (`applicationId "br.ufpi.monolith.a36"`, `compileSdk 35`, `minSdk 26`, `targetSdk 35`, Gradle `8.7`, AGP `8.5.2`).
- **Native Bridge (`window.MonolithAndroid` in `MainActivity.java`):**
  - `httpRequest(method, url, headersJson, body)` (via `HttpURLConnection`, cleartext LAN HTTP enabled via `network_security_config.xml`)
  - `openDialer()`, `openSms()`, `openAlarms()`, `openVideoRecorder()` (never blocked)
  - `setKeepScreenOn(enabled)`, `setOrientationLock(mode)` (`"portrait" | "landscape" | "unlocked"`)
  - `WebChromeClient.onShowFileChooser` wired to Android camera (`MediaStore.ACTION_IMAGE_CAPTURE` via `FileProvider`) + gallery for handwritten FBD/derivation capture.

### Locked Mobile Constants & Functions (for `m4` & `q4` parity)
- `mobile/src/types.ts`:
  - `EMERGENCY_BYPASS_PHRASE = "I confirm emergency blocker bypass for today's study session"`
  - `A36_REQUIRED_ALLOWLIST = ["emergency_calls", "phone_sms", "alarms", "camera_timelapse"]`
  - `LAN_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024`
  - `ALLOWED_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"]`
  - Interfaces: `PairingConfig`, `LanSyncStatePayload`, `MobileLockReason`, `MobileLockEvaluation`, `LocalBypassAuditEntry`, `TimelapseSessionRecord`, `UploadAttachmentResult`.
- `mobile/src/state/lockEngine.ts`:
  - `sanitizeAllowlist(raw?: readonly string[]): string[]` — always includes the 4 mandatory A36 allowlist entries.
  - `evaluateEffectiveLockState(cachedState: LanSyncStatePayload | null, nowDate: string, nowHHMM: string, isOnline: boolean, localBypassDate: string | null): MobileLockEvaluation`:
    - Zero rollover debt: if `cachedState && cachedState.date !== nowDate`, resets displayed `status` to `"PENDING"`, ignores prior day's `DONE` and prior day's bypass, while continuing to enforce last-synced `deadline_time` (fallback `"20:00"`).
    - Same day (`cachedState.date === nowDate`):
      1. `status === "DONE"` → `locked: false`, `reason: "SESSION_DONE"`.
      2. `localBypassDate === nowDate` → `locked: false`, `reason: "LOCAL_BYPASS"`.
      3. `lock_active === true` → `locked: true`, `reason: "DESKTOP_LOCK_ACTIVE"`.
      4. `nowHHMM >= deadline_time` → `locked: true`, `reason: "OFFLINE_DEADLINE_ENFORCED"` (toggling Wi-Fi off does NOT bypass).
      5. `nowHHMM >= soft_warning_time && status === "PENDING"` → `locked: false`, `soft_warning: true`, `reason: "SOFT_WARNING"`.
      6. Else → `locked: false`, `reason: "UNLOCKED"`.
    - When `cachedState === null`: still enforces fallback `"20:00"` deadline (`OFFLINE_DEADLINE_ENFORCED`) and `"19:00"` soft warning (`SOFT_WARNING`).
  - `validateBypassPhrase(input: string): { valid: boolean; charCount: number; error?: string }`
  - `validateAttachmentCandidate(filename: string, mimeType: string, sizeBytes: number): { valid: boolean; error?: string }`
  - `isValidHostPort(host: string, port: number): boolean`
- `mobile/src/api/lanClient.ts`: `MonolithLanClient` (`sendHeartbeat`, `fetchState`, `uploadAttachment`) supporting injectable HTTP transport (`window.MonolithAndroid` or `fetch`).
- `mobile/src/storage/localStore.ts`: `MobileLocalStore` persisting pairing config, cached `LanSyncStatePayload`, local bypass audit entries, and timelapse session records in `Storage`.

## 6. GitHub Actions CI/CD & Artifact Contract
- **File:** `.github/workflows/build-release.yml`
- **Triggers:** `push` on tags `v*`, plus `workflow_dispatch`.
- **Permissions:** `contents: write`
- **Jobs & Artifacts:**
  1. `build-windows` (`windows-latest`): Node.js 22 + Rust stable + `npm ci` + `npm run typecheck` + `npm run test` + `npm run build` + `npx tauri build --bundles nsis` → uploads artifact `monolith-windows-exe` containing `monolith-windows-x64-${VERSION}-setup.exe`.
  2. `build-android` (`ubuntu-latest`): Node.js 22 + Java 17 (Temurin) + Android SDK + Gradle 8.7 + `cd mobile && npm ci && npm run typecheck && npm run test && npm run build` + `cd mobile/android && gradle assembleDebug --no-daemon` → uploads artifact `monolith-android-apk` containing `monolith-galaxy-a36-${VERSION}-debug.apk`.
  3. `publish-release` (`ubuntu-latest`, `needs: [build-windows, build-android]`, `if: startsWith(github.ref, 'refs/tags/v')`): downloads both artifacts and attaches both `.exe` and `.apk` to the GitHub Release via `softprops/action-gh-release@v2`.
