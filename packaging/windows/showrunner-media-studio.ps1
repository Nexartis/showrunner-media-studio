# SPDX-License-Identifier: MIT
# Windows 11 Self-Contained Launcher for AIMVS Showrunner Media Studio
param(
  [int]$Port = 5180,
  [switch]$NoBrowser,
  [string]$SiteUrl = ""
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeDir = Join-Path $ScriptDir "runtime"
$NodeExe = Join-Path $RuntimeDir "node.exe"
if (-not (Test-Path $NodeExe)) {
  $NodeExe = Join-Path $RuntimeDir "bin\node.exe"
}
$ServerEntry = Join-Path $RuntimeDir "build\index.js"

if (-not (Test-Path $NodeExe)) {
  $NodeExe = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source)
}
if (-not (Test-Path $NodeExe)) {
  Write-Error "Portable node.exe not found in $RuntimeDir and node.exe is not in PATH."
  exit 1
}

$AppDataDir = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
$DataDir = Join-Path $AppDataDir "Showrunner Media Studio\data"
$EnvFile = Join-Path $AppDataDir "Showrunner Media Studio\env"

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

if (Test-Path $EnvFile) {
  Get-Content $EnvFile | ForEach-Object {
    if ($_ -match '^(SHOWRUNNER_BASE_URL|SHOWRUNNER_ALLOWED_ORIGINS)="?([^"]*)"?$') {
      [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], "Process")
    }
  }
}

if ($SiteUrl -ne "") {
  $validSite = ($SiteUrl -match '^https://[^\s"`$;''\\]+$') -or ($SiteUrl -match '^http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?(/[^\s"`$;''\\]*)?$')
  if (-not $validSite) {
    Write-Error "SiteUrl must be an https:// origin or loopback http://127.0.0.1 URL without whitespace or shell characters"
    exit 1
  }
  $env:SHOWRUNNER_BASE_URL = $SiteUrl.TrimEnd('/')
}

$env:HOST = "127.0.0.1"
$env:PORT = "$Port"
$env:ORIGIN = "http://127.0.0.1:$Port"
$env:MEDIA_STUDIO_RUNTIME_ROOT = $RuntimeDir
$env:MEDIA_STUDIO_DATA_DIR = $DataDir
# Runtime assets are read from the bundle. Keep mutable state under the user
# profile, even when a shortcut or URI handler starts in another directory.
if (-not $env:MEDIA_STUDIO_FONT_DIR) {
  $env:MEDIA_STUDIO_FONT_DIR = Join-Path $RuntimeDir "static\fonts"
}
if (-not $env:MEDIA_STUDIO_DB_PATH) {
  $env:MEDIA_STUDIO_DB_PATH = Join-Path $DataDir "control-plane.db"
}
if (-not $env:MEDIA_STUDIO_ARTIFACT_ROOT) {
  $env:MEDIA_STUDIO_ARTIFACT_ROOT = Join-Path $DataDir "artifacts"
}
$env:ENVIRONMENT = "local"
$env:MEDIA_STUDIO_RUNTIME = "local"
$env:MEDIA_STUDIO_DESKTOP_RUNTIME = "1"
$env:NODE_ENV = "production"

Write-Host "Starting AIMVS Showrunner Media Studio on http://127.0.0.1:$Port ..." -ForegroundColor Cyan

if (-not $NoBrowser) {
  Start-Job -ScriptBlock {
    param($TargetPort)
    for ($i = 0; $i -lt 40; $i++) {
      try {
        $resp = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$TargetPort/api/health" -TimeoutSec 2
        if ($resp.StatusCode -eq 200) {
          Start-Process "http://127.0.0.1:$TargetPort"
          break
        }
      } catch {
        Start-Sleep -Milliseconds 250
      }
    }
  } -ArgumentList $Port | Out-Null
}

Push-Location -LiteralPath $DataDir
try {
  & $NodeExe $ServerEntry
  $ServerExitCode = $LASTEXITCODE
} finally {
  Pop-Location
}
exit $ServerExitCode
