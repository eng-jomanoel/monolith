# Read-only preflight for the single-signer debug APKs produced by Monolith.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$PreviousApk,
    [Parameter(Mandatory)][string]$CandidateApk,
    [string]$BuildTools = (Join-Path "$env:ANDROID_HOME" "build-tools\35.0.0")
)
$ErrorActionPreference = "Stop"

function Read-MonolithApk([string]$File) {
    $resolved = (Resolve-Path -LiteralPath $File).Path
    $verification = & (Join-Path $BuildTools "apksigner.bat") verify --print-certs $resolved
    if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed for $resolved" }
    $signers = @($verification | Select-String '^Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]{64})$')
    if ($signers.Count -ne 1) { throw "Expected one signing certificate for $resolved" }

    $badging = & (Join-Path $BuildTools "aapt.exe") dump badging $resolved
    if ($LASTEXITCODE -ne 0) { throw "Could not read APK metadata for $resolved" }
    if ($badging[0] -notmatch "^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'") {
        throw "Unexpected package metadata for $resolved"
    }
    [pscustomobject]@{
        Id = $Matches[1]
        Code = [long]$Matches[2]
        Version = $Matches[3]
        Signer = $signers[0].Matches[0].Groups[1].Value
    }
}

$old = Read-MonolithApk $PreviousApk
$new = Read-MonolithApk $CandidateApk
$old, $new | Format-List
if ($new.Id -notin @("br.ufpi.monolith.a36", "br.ufpi.monolith.a36.preview")) {
    throw "Unexpected Monolith application ID."
}
if ($old.Id -ne $new.Id) {
    throw "Separate applications. Existing local data is not shared."
}
if ($old.Signer -ne $new.Signer) {
    throw "Different signing certificates. Keep the installed app and use Preview separately."
}
if ($new.Code -lt $old.Code) { throw "Downgrade refused. Keep the installed app." }
Write-Output "PASS - application ID, signing certificate and version code are compatible."
