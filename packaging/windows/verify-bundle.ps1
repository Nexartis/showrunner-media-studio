# SPDX-License-Identifier: MIT
# Exercise the actual ZIP, including paths with spaces, in a disposable profile.
$ErrorActionPreference = 'Stop'
$Root = Join-Path $env:RUNNER_TEMP "Studio smoke $([guid]::NewGuid())"
$env:LOCALAPPDATA = Join-Path $Root 'Local App Data'
$env:MEDIA_STUDIO_DISABLE_AUTOPILOT = '1'
Expand-Archive -LiteralPath 'dist/windows/showrunner-media-studio-win32-x64.zip' -DestinationPath $Root
$Bundle = @(Get-ChildItem -LiteralPath $Root -Directory -Filter 'showrunner-media-studio-*-win32-x64')
if ($Bundle.Count -ne 1) { throw 'Unexpected Windows ZIP layout' }
$Launcher = Join-Path $Bundle[0].FullName 'showrunner-media-studio.ps1'
$Portable = Join-Path $Bundle[0].FullName 'runtime/node.exe'
if (!(Test-Path -LiteralPath $Portable)) { throw 'Missing portable Node runtime' }
$Port = 53497
$Origin = "http://127.0.0.1:$Port"
$App = Start-Process powershell.exe -WorkingDirectory $Root -PassThru -NoNewWindow -ArgumentList "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Launcher`" -NoBrowser -Port $Port"
try {
  $Ready = $false
  for ($i = 0; $i -lt 90; $i++) {
    if ($App.HasExited) { throw "Studio exited during startup with code $($App.ExitCode)" }
    try {
      $Health = Invoke-WebRequest "$Origin/api/health" -TimeoutSec 3 -UseBasicParsing
      if ($Health.StatusCode -eq 200) { $Ready = $true; break }
    } catch { Start-Sleep -Milliseconds 500 }
  }
  if (!$Ready) { throw 'Packaged Windows server did not start' }
  $Storage = Invoke-RestMethod "$Origin/api/local/storage" -TimeoutSec 20
  if (!$Storage.ok -or !$Storage.workingStorage.online) { throw 'Local storage unavailable' }
  if (!(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Showrunner Media Studio/data/control-plane.db'))) { throw 'Missing profile database' }
  $StudioPage = Invoke-WebRequest $Origin -TimeoutSec 30 -UseBasicParsing
  if ($StudioPage.Content -notmatch 'Turn submissions') { throw 'Missing production home' }
  Write-Output 'Windows ZIP ready with local storage and Production Home'
} finally {
  if (!$App.HasExited) { & taskkill.exe /PID $App.Id /T /F | Out-Null }
}
