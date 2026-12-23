# Monolith Build & Release Guide

Build instructions for the **Windows 10 Pro** desktop application (Tauri v2 + NSIS) and the **Samsung Galaxy A36** local-first Android companion app.

## 1. Local Windows 10 Pro Desktop Build

### Prerequisites
- Node.js 22 (with `npm`)
- Rust stable toolchain (`rustup`)
- Microsoft C++ Build Tools (Desktop development with C++)
- WebView2 Runtime (preinstalled on modern Windows 10 Pro)

### Development Server
From the repository root (PowerShell):

```powershell
npm.cmd ci
npm.cmd run tauri dev
```

### Verification & NSIS Installer Build
From the repository root (PowerShell):

```powershell
npm.cmd run typecheck
npm.cmd run test
npm.cmd run build
npx.cmd tauri build --bundles nsis
```

The generated installer is placed under:

```text
src-tauri\target\release\bundle\nsis\*-setup.exe
```

## 2. Local Samsung Galaxy A36 Companion Build

### Prerequisites
- Node.js 22 (with `npm`)
- JDK 17 (Eclipse Temurin)
- Android SDK with `platforms;android-35` and `build-tools;35.0.0`
- Gradle 8.7

### Upgrade compatibility

The 0.4.2 candidate keeps the Windows product name, application identifier and
database location. The v0.4.1-test Windows installer reports 0.1.0 internally.
Close the app and back up its configuration and data directories, including
attachments, before installing. Verify the archive and images after upgrading.

Android retains `br.ufpi.monolith.a36` and advances from version code 4 to 5.
Before using `adb install -r`, run `apksigner verify --print-certs` on the
installed build's APK and the candidate. The signer SHA-256 digests must match.
The two previous test builds used different debug certificates. Do not
uninstall to bypass a mismatch. Uninstallation removes local pairing, cached
state, bypass history and reel logs.

To reuse the local candidate's debug signing identity on this Windows account,
set the following in each build shell before invoking Gradle. Keep this directory
private and outside source control. This is for test builds only.

```powershell
$env:ANDROID_USER_HOME = Join-Path $env:LOCALAPPDATA "MonolithBuild\android"
```

New CI runners generate independent debug keys. Their APKs cannot be assumed
to upgrade previous installations. A stable distribution signing identity
is needed before public updates.

### Keeping an older A36 installation

When the old certificate is unavailable or the signer is unknown, leave the
old app installed. Build the separate **Monolith A36 Preview** package with
the same local signing setup above. After building the mobile web assets, run
the following from the Android project directory.

```powershell
gradle assemblePreview --no-daemon
adb install app/build/outputs/apk/preview/app-preview.apk
```

The preview uses application ID `br.ufpi.monolith.a36.preview` and its own
camera provider. It starts with empty local storage. Pair it with the same
desktop to read the current session. Pairing does not transfer local bypass
or timelapse history. That history stays available in the old app.
Preview uploads go to the same desktop session, so avoid sending a photo twice.

Check the actual previously installed APK and the proposed update from the
repository root with JDK 17 and Android build tools 35.0.0 available.

```powershell
.\scripts\verify\verify-android-upgrade.ps1 -PreviousApk .\previous.apk -CandidateApk .\candidate.apk
```

This read-only preflight checks both signatures, the application ID, signer
and version codes. It does not install or remove anything.

Keep the same build type and signing key for subsequent updates. Use
`adb install -r` only when application ID and signer both match and the
version code is not lower. If verification fails, stop and retain both apps.
Do not clear app storage, downgrade or uninstall to force an upgrade.

### Build Web Assets & Debug APK
From the repository root (PowerShell):

```powershell
Set-Location mobile
npm.cmd ci
npm.cmd run typecheck
npm.cmd run test
npm.cmd run build
Set-Location android
gradle assembleDebug --no-daemon
```

Or in a single bash/cmd command:

```bash
cd mobile && npm.cmd ci && npm.cmd run build && cd android && gradle assembleDebug --no-daemon
```

Verify that `mobile/android/app/src/main/assets/www/index.html` exists after `npm.cmd run build`.

The generated debug APK is placed at:

```text
mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

### Installing on Samsung Galaxy A36
1. Copy the `.apk` to the Samsung Galaxy A36 (or install over USB with `adb install -r`).
2. Allow installation from the chosen file manager/browser if prompted.
3. Keep the phone on the same local Wi-Fi LAN as the Windows desktop to pair with the LAN sync server. Emergency calls, Phone/SMS, and Alarms remain accessible at all times.

## 3. Automated GitHub Actions Builds

Workflow file: [`.github/workflows/build-release.yml`](.github/workflows/build-release.yml)
Repository: `https://github.com/eng-jomanoel/monolith`

The workflow runs two parallel build jobs (`build-windows` on `windows-latest` and `build-android` on `ubuntu-latest`), plus `publish-release` on version tags:

### Trigger via Version Tag Push
Pushing a `v*` tag matching the package version builds both installers and publishes a GitHub Release with release notes and attached assets:

```powershell
git tag -a v0.4.2-test -m "Monolith v0.4.2-test"
git push origin v0.4.2-test
```

### Trigger via One-Click Manual Run (`workflow_dispatch`)
1. Open `https://github.com/eng-jomanoel/monolith/actions/workflows/build-release.yml`.
2. Click **Run workflow**, select the target branch, and confirm.
3. Download the built artifacts from the completed workflow run summary (files use version `v0.4.2-dispatch-<run_number>`).

## 4. Direct Download Links

- **Tagged Releases (`.exe` + `.apk`):** `https://github.com/eng-jomanoel/monolith/releases`
- **Workflow Runs & Artifacts:** `https://github.com/eng-jomanoel/monolith/actions/workflows/build-release.yml`

| Platform | Artifact Name | Packaged Filename |
| --- | --- | --- |
| Windows 10 Pro (x64) | `monolith-windows-exe` | `monolith-windows-x64-<VERSION>-setup.exe` |
| Samsung Galaxy A36 | `monolith-android-apk` | `monolith-galaxy-a36-<VERSION>-debug.apk` |
