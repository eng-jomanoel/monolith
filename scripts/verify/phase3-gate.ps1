$ErrorActionPreference = "Stop"

$env:CARGO_TARGET_DIR = "C:\Users\joman\.gemini\antigravity\scratch\ufpi-study-tracker-cargo-target"

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Push-Location $repoRoot

$gates = @(
    @{ Name = "cargo test"; Command = { cargo test --manifest-path src-tauri/Cargo.toml } },
    @{ Name = "cargo check --all-targets"; Command = { cargo check --all-targets --manifest-path src-tauri/Cargo.toml } },
    @{ Name = "npm.cmd run typecheck"; Command = { npm.cmd run typecheck } },
    @{ Name = "npm.cmd test"; Command = { npm.cmd test } },
    @{ Name = "npm.cmd run build"; Command = { npm.cmd run build } }
)

$results = @()
$failed = $false

try {
    foreach ($gate in $gates) {
        Write-Host ""
        Write-Host "=== Running: $($gate.Name) ===" -ForegroundColor Cyan
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        & $gate.Command
        $exitCode = $LASTEXITCODE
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
}
finally {
    Pop-Location
}

Write-Host ""
Write-Host "=== Phase 3 Verification Gate Summary ===" -ForegroundColor Yellow
$results | Format-Table -AutoSize

if ($failed) {
    exit 1
}
exit 0
