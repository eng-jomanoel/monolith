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
Pushing any tag matching `v*` builds both installers and publishes a GitHub Release with release notes and attached assets:

```powershell
git tag -a v0.4.0-test -m "Monolith v0.4.0-test"
git push origin v0.4.0-test
```

### Trigger via One-Click Manual Run (`workflow_dispatch`)
1. Open `https://github.com/eng-jomanoel/monolith/actions/workflows/build-release.yml`.
2. Click **Run workflow**, select the target branch, and confirm.
3. Download the built artifacts from the completed workflow run summary (files use version `v0.4.0-dispatch-<run_number>`).

## 4. Direct Download Links

- **Tagged Releases (`.exe` + `.apk`):** `https://github.com/eng-jomanoel/monolith/releases`
- **Workflow Runs & Artifacts:** `https://github.com/eng-jomanoel/monolith/actions/workflows/build-release.yml`

| Platform | Artifact Name | Packaged Filename |
| --- | --- | --- |
| Windows 10 Pro (x64) | `monolith-windows-exe` | `monolith-windows-x64-<VERSION>-setup.exe` |
| Samsung Galaxy A36 | `monolith-android-apk` | `monolith-galaxy-a36-<VERSION>-debug.apk` |
