# SPDX-License-Identifier: MIT
# Windows 11 Self-Contained Launcher for AIMVS Showrunner Media Studio
[CmdletBinding(PositionalBinding=$false)]
param(
  [ValidateRange(1,65535)][int]$Port = 5180,
  [switch]$NoBrowser,
  [string]$SiteUrl = "",
  [Parameter(ValueFromRemainingArguments=$true)][string[]]$ForwardArgs
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RuntimeDir = Join-Path $ScriptDir "runtime"
$NodeExe = Join-Path $RuntimeDir "node.exe"
if (-not (Test-Path $NodeExe)) {
  $NodeExe = Join-Path $RuntimeDir "bin\node.exe"
}
$ServerEntry = Join-Path $RuntimeDir "workers\windows-start.mjs"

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

function Test-IsTmpCompileCachePath {
  param([string]$RawPath)
  if (-not $RawPath) { return $false }
  $trimmed = $RawPath.Trim()
  if (-not $trimmed) { return $false }
  $norm = ($trimmed -replace '\\', '/') -replace '/+', '/'
  $isRooted = $norm.StartsWith('/')
  $segments = [System.Collections.Generic.List[string]]::new()
  foreach ($part in $norm.Split('/')) {
    if (-not $part -or $part -eq '.') { continue }
    if ($part -eq '..') {
      if ($segments.Count -gt 0 -and $segments[$segments.Count - 1] -ne '..') {
        $segments.RemoveAt($segments.Count - 1)
      } elseif (-not $isRooted) {
        $segments.Add('..')
      }
      continue
    }
    $segments.Add($part)
  }
  $resolved = if ($isRooted) { '/' + ($segments -join '/') } else { $segments -join '/' }
  return ($resolved -ieq '/tmp' -or $resolved -ilike '/tmp/*')
}

if (Test-Path $EnvFile) {
  $AllowedEnvKeys = @(
    "SHOWRUNNER_BASE_URL",
    "SHOWRUNNER_ALLOWED_ORIGINS",
    "MEDIA_STUDIO_DISABLE_AUTOPILOT",
    "MEDIA_STUDIO_DATA_DIR",
    "MEDIA_STUDIO_INTAKE_ROOT",
    "MEDIA_STUDIO_ARTIFACT_ROOT",
    "DJ_SETS_VIDEO_ENCODER",
    "MEDIA_STUDIO_FFMPEG_THREADS",
    "MEDIA_STUDIO_ONNX_THREADS",
    "MEDIA_STUDIO_SHARP_CONCURRENCY",
    "NODE_COMPILE_CACHE"
  )
  Get-Content $EnvFile | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) { return }
    if ($line -match '^export\s+(.+)$') {
      $line = $Matches[1].Trim()
    }
    $eqIdx = $line.IndexOf('=')
    if ($eqIdx -le 0) { return }
    $key = $line.Substring(0, $eqIdx).Trim()
    $val = $line.Substring($eqIdx + 1).Trim()
    if ($val.Length -ge 2 -and (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'")))) {
      $val = $val.Substring(1, $val.Length - 2)
    }
    if (-not $val) { return }
    if ($AllowedEnvKeys -contains $key) {
      if ($key -eq "NODE_COMPILE_CACHE") {
        if (Test-IsTmpCompileCachePath $val) {
          return
        }
      }
      if (-not [Environment]::GetEnvironmentVariable($key, "Process")) {
        [Environment]::SetEnvironmentVariable($key, $val, "Process")
      }
    }
  }
}

if ($env:MEDIA_STUDIO_DATA_DIR) {
  $DataDir = $env:MEDIA_STUDIO_DATA_DIR
}
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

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
$env:MEDIA_STUDIO_DESKTOP_RUNTIME = "1"
$env:NODE_ENV = "production"

$ExistingCompileCache = if ($env:NODE_COMPILE_CACHE) { $env:NODE_COMPILE_CACHE.Trim() } else { "" }
if (-not $ExistingCompileCache -or (Test-IsTmpCompileCachePath $ExistingCompileCache)) {
  $env:NODE_COMPILE_CACHE = Join-Path $DataDir "cache\node-compile-cache"
}
New-Item -ItemType Directory -Force -Path $env:NODE_COMPILE_CACHE | Out-Null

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

if ($ForwardArgs -and $ForwardArgs.Count -gt 0) {
  & $NodeExe $ServerEntry @ForwardArgs
} else {
  & $NodeExe $ServerEntry
}
exit $LASTEXITCODE
