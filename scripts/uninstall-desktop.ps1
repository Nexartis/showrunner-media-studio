# SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
# Copyright (c) 2026 Nexartis, LLC. All rights reserved.

<#
.SYNOPSIS
    Showrunner Media Studio Desktop Uninstaller for Windows (PC)
.DESCRIPTION
    Terminates running instances, removes Start Menu & Desktop shortcuts,
    unregisters registry protocol handlers, and deletes application files.
#>

param(
    [switch]$Purge = $false
)

$ErrorActionPreference = "SilentlyContinue"

Write-Host "=== Showrunner Media Studio Windows (PC) Desktop Uninstaller ===" -ForegroundColor Cyan

# 1. Terminate running processes
Write-Host "`n--- Step 1/4: Terminating Running Processes ---" -ForegroundColor Yellow
Get-Process -Name "Showrunner-MediaStudio" | Stop-Process -Force
Get-Process -Name "laufey_webview" | Stop-Process -Force
Start-Sleep -Seconds 1
Write-Host "✓ Processes stopped." -ForegroundColor Green

# 2. Remove Shortcuts
Write-Host "`n--- Step 2/4: Removing Windows Shortcuts ---" -ForegroundColor Yellow
$StartShortcut = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Showrunner Media Studio.lnk"
if (Test-Path $StartShortcut) {
    Remove-Item -Path $StartShortcut -Force
    Write-Host "✓ Removed Start Menu shortcut." -ForegroundColor Green
}

$DesktopDir = [Environment]::GetFolderPath("Desktop")
$DesktopShortcut = Join-Path $DesktopDir "Showrunner Media Studio.lnk"
if (Test-Path $DesktopShortcut) {
    Remove-Item -Path $DesktopShortcut -Force
    Write-Host "✓ Removed Desktop shortcut." -ForegroundColor Green
}

# 3. Unregister Registry Protocol Handlers
Write-Host "`n--- Step 3/4: Unregistering Protocol Handlers ---" -ForegroundColor Yellow
$Protocols = @("showrunner", "aimvs")
foreach ($proto in $Protocols) {
    $RegPath = "HKCU:\Software\Classes\$proto"
    if (Test-Path $RegPath) {
        Remove-Item -Path $RegPath -Recurse -Force
        Write-Host "✓ Removed protocol handler: $proto://" -ForegroundColor Green
    }
}

# 4. Remove Installed Files
Write-Host "`n--- Step 4/4: Removing Application Files ---" -ForegroundColor Yellow
$InstallDir = Join-Path $env:LOCALAPPDATA "Programs\Showrunner-MediaStudio"
if (Test-Path $InstallDir) {
    Remove-Item -Path $InstallDir -Recurse -Force
    Write-Host "✓ Removed application directory: $InstallDir" -ForegroundColor Green
}

$CmdLauncher = Join-Path $env:USERPROFILE ".local\bin\showrunner-studio.cmd"
if (Test-Path $CmdLauncher) {
    Remove-Item -Path $CmdLauncher -Force
    Write-Host "✓ Removed CLI launcher: $CmdLauncher" -ForegroundColor Green
}

if ($Purge) {
    $UserDataDir = Join-Path $env:USERPROFILE ".media-studio"
    if (Test-Path $UserDataDir) {
        Remove-Item -Path $UserDataDir -Recurse -Force
        Write-Host "✓ Purged user data directory: $UserDataDir" -ForegroundColor Green
    }
}

Write-Host "`n=== Uninstallation Complete! ===" -ForegroundColor Cyan
