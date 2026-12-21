$ErrorActionPreference = "Stop"

$env:CARGO_TARGET_DIR = "C:\Users\joman\.gemini\antigravity\scratch\ufpi-study-tracker-cargo-target"

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$mobileDir = Join-Path $repoRoot "mobile"
$androidIndexHtml = Join-Path $mobileDir "android\app\src\main\assets\www\index.html"

$gates = @(
    @{
        Name = "Desktop regression (phase3-gate.ps1)"
        Command = {
            powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "phase3-gate.ps1")
        }
        WorkDir = $repoRoot
    },
    @{
        Name = "Workflow validation (validate-workflow.py)"
        Command = {
            python (Join-Path $PSScriptRoot "validate-workflow.py")
        }
        WorkDir = $repoRoot
    },
    @{
        Name = "Mobile typecheck (npm.cmd run typecheck)"
        Command = { npm.cmd run typecheck }
        WorkDir = $mobileDir
    },
    @{
        Name = "Mobile tests (npm.cmd test)"
        Command = { npm.cmd test }
        WorkDir = $mobileDir
    },
    @{
        Name = "Mobile build + assets check"
        Command = {
            npm.cmd run build
            if ($LASTEXITCODE -ne 0) { return }
            if (-not (Test-Path -Path $androidIndexHtml -PathType Leaf)) {
                Write-Host "ERROR: Missing mirrored Android web asset: $androidIndexHtml" -ForegroundColor Red
                $global:LASTEXITCODE = 1
            } else {
                Write-Host "Verified Android web asset: $androidIndexHtml" -ForegroundColor Green
                $global:LASTEXITCODE = 0
            }
        }
        WorkDir = $mobileDir
    }
)

$results = @()
$failed = $false

foreach ($gate in $gates) {
    Write-Host ""
    Write-Host "=== Running: $($gate.Name) ===" -ForegroundColor Cyan
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $exitCode = 1
    Push-Location $gate.WorkDir
    try {
        $global:LASTEXITCODE = 0
        & $gate.Command
        $exitCode = $LASTEXITCODE
    }
    catch {
        Write-Host "EXCEPTION: $($_.Exception.Message)" -ForegroundColor Red
        $exitCode = 1
    }
    finally {
        Pop-Location
    }
    $sw.Stop()

    $status = if ($exitCode -eq 0) { "PASS" } else { "FAIL" }
    if ($exitCode -ne 0) {
        $failed = $true
    }

    $results += [PSCustomObject]@{
        Gate     = $gate.Name
        Status   = $status
        ExitCode = $exitCode
        Duration = "{0:N1}s" -f $sw.Elapsed.TotalSeconds
    }
}

Write-Host ""
Write-Host "=== Phase 4 Verification Gate Summary ===" -ForegroundColor Yellow
$results | Format-Table -AutoSize

if ($failed) {
    exit 1
}
exit 0
