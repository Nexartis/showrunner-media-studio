# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Nexartis, LLC. All rights reserved.

<#
.SYNOPSIS
    Showrunner Media Studio Desktop Installer for Windows (PC)
.DESCRIPTION
    Compiles native desktop container, installs executable & AppIcon.ico,
    creates Start Menu & Desktop shortcuts, and registers showrunner:// and aimvs:// protocol handlers.
#>

param(
    [switch]$SkipBuild = $false,
    [switch]$NoShortcuts = $false
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir "..")

Write-Host "=== Showrunner Media Studio Windows (PC) Desktop Installer ===" -ForegroundColor Cyan
Write-Host "Target Platform: Windows x64 / ARM64" -ForegroundColor Gray
Write-Host "Repository Root: $RepoRoot" -ForegroundColor Gray

Set-Location $RepoRoot

# 1. Ensure Icons Exist
Write-Host "`n--- Step 1/5: Generating Windows AppIcon.ico and Web Assets ---" -ForegroundColor Yellow
if (Get-Command node -ErrorAction SilentlyContinue) {
    node scripts/build-icons.mjs
} else {
    Write-Warning "Node.js not detected in PATH; verifying existing AppIcon.ico..."
}

$IconSource = Join-Path $RepoRoot "desktop\AppIcon.ico"
if (-not (Test-Path $IconSource)) {
    $IconSource = Join-Path $RepoRoot "static\assets\AppIcon.ico"
}
if (-not (Test-Path $IconSource)) {
    Write-Error "Required application icon (AppIcon.ico) was not found."
    exit 1
}

# 1.5. Build & Verify Bundled StudioRuntime + Portable Node
if (-not $SkipBuild) {
    Write-Host "`n--- Step 2/6: Building & Verifying StudioRuntime ---" -ForegroundColor Yellow
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-Error "Node.js 22+ is required to bundle StudioRuntime."
        exit 1
    }
    node scripts/desktop-runtime.mjs --verify
    if ($LASTEXITCODE -ne 0) {
        Write-Error "desktop-runtime verification failed."
        exit 1
    }
}

# 2. Compile Deno Desktop Binary
if (-not $SkipBuild) {
    Write-Host "`n--- Step 3/6: Compiling Native Deno Desktop Executable for Windows ---" -ForegroundColor Yellow
    if (-not (Get-Command deno -ErrorAction SilentlyContinue)) {
        Write-Error "Deno runtime is required. Please install Deno via 'winget install DenoLand.Deno' or from https://deno.land"
        exit 1
    }
    
    # Run deno build
    $DenoConfig = Join-Path $RepoRoot "desktop\deno.json"
    deno task --config $DenoConfig build:win
}

$ExeSource = Join-Path $RepoRoot "desktop\Showrunner-MediaStudio.exe"
if (-not (Test-Path $ExeSource)) {
    $ExeSource = Join-Path $RepoRoot "Showrunner-MediaStudio.exe"
}
if (-not (Test-Path $ExeSource)) {
    Write-Error "Showrunner-MediaStudio.exe was not found. Build may have failed."
    exit 1
}

# 3. Determine Installation Destination
$InstallDir = Join-Path $env:LOCALAPPDATA "Programs\Showrunner-MediaStudio"
Write-Host "`n--- Step 3/5: Installing Files to $InstallDir ---" -ForegroundColor Yellow

# Terminate running instances
Get-Process -Name "Showrunner-MediaStudio" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Get-Process -Name "laufey_webview" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1

if (-not (Test-Path $InstallDir)) {
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
}

$DestExe = Join-Path $InstallDir "Showrunner-MediaStudio.exe"
$DestIco = Join-Path $InstallDir "AppIcon.ico"

Copy-Item -Path $ExeSource -Destination $DestExe -Force
Copy-Item -Path $IconSource -Destination $DestIco -Force

$RuntimeSrc = Join-Path $RepoRoot "desktop\package\runtime"
$RuntimeDest = Join-Path $InstallDir "StudioRuntime"
if (Test-Path $RuntimeSrc) {
    if (Test-Path $RuntimeDest) {
        Remove-Item -Path $RuntimeDest -Recurse -Force
    }
    Copy-Item -Path $RuntimeSrc -Destination $RuntimeDest -Recurse -Force
    $NodeDest = Join-Path $RuntimeDest "node.exe"
    if (Get-Command node -ErrorAction SilentlyContinue) {
        node scripts/stage-portable-node.mjs $NodeDest
    }
}

# 4. Create Windows Shortcuts (Start Menu & Desktop)
if (-not $NoShortcuts) {
    Write-Host "`n--- Step 4/5: Creating Windows Shortcuts ---" -ForegroundColor Yellow
    $WshShell = New-Object -ComObject WScript.Shell
    
    # Start Menu Shortcut
    $StartMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
    if (Test-Path $StartMenuDir) {
        $StartShortcutPath = Join-Path $StartMenuDir "Showrunner Media Studio.lnk"
        $StartShortcut = $WshShell.CreateShortcut($StartShortcutPath)
        $StartShortcut.TargetPath = $DestExe
        $StartShortcut.WorkingDirectory = $InstallDir
        $StartShortcut.IconLocation = "$DestIco,0"
        $StartShortcut.Description = "Showrunner Media Studio"
        $StartShortcut.Save()
        Write-Host "✓ Start Menu Shortcut created: $StartShortcutPath" -ForegroundColor Green
    }
    
    # Desktop Shortcut
    $DesktopDir = [Environment]::GetFolderPath("Desktop")
    if (Test-Path $DesktopDir) {
        $DesktopShortcutPath = Join-Path $DesktopDir "Showrunner Media Studio.lnk"
        $DesktopShortcut = $WshShell.CreateShortcut($DesktopShortcutPath)
        $DesktopShortcut.TargetPath = $DestExe
        $DesktopShortcut.WorkingDirectory = $InstallDir
        $DesktopShortcut.IconLocation = "$DestIco,0"
        $DesktopShortcut.Description = "Showrunner Media Studio"
        $DesktopShortcut.Save()
        Write-Host "✓ Desktop Shortcut created: $DesktopShortcutPath" -ForegroundColor Green
    }
}

# 5. Register Protocol Handlers in Windows Registry (showrunner:// and aimvs://)
Write-Host "`n--- Step 5/5: Registering URL Protocol Handlers ---" -ForegroundColor Yellow

$Protocols = @("showrunner", "aimvs")
foreach ($proto in $Protocols) {
    $RegPath = "HKCU:\Software\Classes\$proto"
    New-Item -Path $RegPath -Force | Out-Null
    Set-ItemProperty -Path $RegPath -Name "(Default)" -Value "URL:Showrunner Media Studio Protocol"
    Set-ItemProperty -Path $RegPath -Name "URL Protocol" -Value ""
    
    $IconPath = Join-Path $RegPath "DefaultIcon"
    New-Item -Path $IconPath -Force | Out-Null
    Set-ItemProperty -Path $IconPath -Name "(Default)" -Value "$DestIco,0"
    
    $CmdPath = Join-Path $RegPath "shell\open\command"
    New-Item -Path $CmdPath -Force | Out-Null
    Set-ItemProperty -Path $CmdPath -Name "(Default)" -Value "`"$DestExe`" `"%1`""
    Write-Host "✓ Registered protocol: $proto:// -> $DestExe" -ForegroundColor Green
}

# Create Windows CLI Launcher
$BinDir = Join-Path $env:USERPROFILE ".local\bin"
if (-not (Test-Path $BinDir)) {
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
}
$CmdLauncher = Join-Path $BinDir "showrunner-studio.cmd"
@"
@echo off
start "" "$DestExe" %*
"@ | Out-File -FilePath $CmdLauncher -Encoding ascii -Force

Write-Host "`n============================================================" -ForegroundColor Cyan
Write-Host "Showrunner Media Studio Installation Complete!" -ForegroundColor Green
Write-Host "Installed Executable: $DestExe" -ForegroundColor White
Write-Host "Installed Icon:       $DestIco" -ForegroundColor White
Write-Host "CLI Launcher:         $CmdLauncher" -ForegroundColor White
Write-Host "Protocols:            showrunner:// and aimvs://" -ForegroundColor White
Write-Host "============================================================`n" -ForegroundColor Cyan
