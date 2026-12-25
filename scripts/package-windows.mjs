#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Package a self-contained Windows 11 ZIP bundle for AIMVS Showrunner Media Studio
// (includes portable node.exe, StudioRuntime, PowerShell launcher, URI protocol registration,
// and user-level install.ps1 / uninstall.ps1).

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagePortableNode } from './stage-portable-node.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
const version = pkg.version || '1.1.0';
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const skipBuild = process.argv.includes('--skip-build');
const bundleName = `showrunner-media-studio-${version}-win32-${arch}`;
const outDir = join(REPO, 'dist', 'windows');
const stageRoot = join(outDir, 'stage', bundleName);
const runtimeSrc = join(REPO, 'desktop', 'package', 'runtime');

function run(cmd, args, opts = {}) {
	const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: REPO, ...opts });
	if (res.error) throw res.error;
	if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited with code ${res.status}`);
}

function sha256File(filePath) {
	const hash = createHash('sha256');
	hash.update(readFileSync(filePath));
	return hash.digest('hex');
}

console.log(`=== Packaging AIMVS Showrunner Media Studio v${version} for Windows 11 (${arch}) ===`);

// 0. Enforce MIT open-source license & hygiene gates
run(process.execPath, [join(REPO, 'scripts', 'audit-open-source.mjs')]);

// 1. Build & verify self-contained StudioRuntime (unless --skip-build)
if (!skipBuild) {
	run(process.execPath, [join(REPO, 'scripts', 'desktop-runtime.mjs'), '--verify']);
} else if (!existsSync(join(runtimeSrc, 'build', 'index.js'))) {
	throw new Error(`--skip-build passed but ${join(runtimeSrc, 'build', 'index.js')} is missing`);
}

// 2. Assemble clean Windows stage folder
rmSync(stageRoot, { recursive: true, force: true });
mkdirSync(stageRoot, { recursive: true });
cpSync(runtimeSrc, join(stageRoot, 'runtime'), { recursive: true });

if (process.platform === 'win32' || process.env.SHOWRUNNER_PORTABLE_NODE_EXE) {
	const customNode = process.env.SHOWRUNNER_PORTABLE_NODE_EXE?.trim();
	if (customNode) {
		copyFileSync(customNode, join(stageRoot, 'runtime', 'node.exe'));
	} else {
		await stagePortableNode(join(stageRoot, 'runtime', 'node.exe'));
	}
}

copyFileSync(
	join(REPO, 'packaging', 'windows', 'showrunner-media-studio.ps1'),
	join(stageRoot, 'showrunner-media-studio.ps1')
);
for (const doc of ['LICENSE', 'NOTICE', 'README.md']) {
	if (existsSync(join(REPO, doc))) {
		copyFileSync(join(REPO, doc), join(stageRoot, doc));
	}
}

const iconSrc = existsSync(join(REPO, 'desktop', 'AppIcon.ico'))
	? join(REPO, 'desktop', 'AppIcon.ico')
	: existsSync(join(REPO, 'static', 'assets', 'AppIcon.ico'))
		? join(REPO, 'static', 'assets', 'AppIcon.ico')
		: null;
if (iconSrc) {
	copyFileSync(iconSrc, join(stageRoot, 'AppIcon.ico'));
}

// Convenience double-click .cmd wrapper
writeFileSync(
	join(stageRoot, 'Showrunner-Media-Studio.cmd'),
	'@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0showrunner-media-studio.ps1" %*\r\n',
	'utf8'
);

// Per-user Windows installer script (installs into %LOCALAPPDATA%\Programs\Showrunner Media Studio)
writeFileSync(
	join(stageRoot, 'install.ps1'),
	`# SPDX-License-Identifier: MIT
param(
  [string]$SiteUrl = "",
  [switch]$DesktopShortcut
)
$ErrorActionPreference = "Stop"
$SrcDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallDir = Join-Path $env:LOCALAPPDATA "Programs\\Showrunner Media Studio"
$ConfigDir = Join-Path $env:LOCALAPPDATA "Showrunner Media Studio"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null

Copy-Item -Path (Join-Path $SrcDir "*") -Destination $InstallDir -Recurse -Force

if ($SiteUrl -ne "") {
  $validSite = ($SiteUrl -match '^https://[^\\s"\`$;''\\\\]+$') -or ($SiteUrl -match '^http://(127\\.0\\.0\\.1|localhost|\\[::1\\])(:[0-9]{1,5})?(/[^\\s"\`$;''\\\\]*)?$')
  if (-not $validSite) {
    Write-Error "SiteUrl must be an https:// origin or loopback http://127.0.0.1 URL without whitespace or shell characters"
    exit 1
  }
  $CleanUrl = $SiteUrl.TrimEnd('/')
  $EnvPath = Join-Path $ConfigDir "env"
  $Preserved = @()
  if (Test-Path $EnvPath) {
    $Preserved = @(Get-Content -Path $EnvPath | Where-Object { $_ -notmatch '^\\s*(?:export\\s+)?SHOWRUNNER_BASE_URL\\s*=' })
  }
  $Preserved += "SHOWRUNNER_BASE_URL=\`"$CleanUrl\`""
  Set-Content -Path $EnvPath -Value $Preserved -Encoding UTF8
}

$LauncherCmd = Join-Path $InstallDir "Showrunner-Media-Studio.cmd"
$IconPath = Join-Path $InstallDir "AppIcon.ico"

# Register showrunner:// and aimvs:// URI handlers per-user
foreach ($proto in @("showrunner", "aimvs")) {
  $RegPath = "HKCU:\\Software\\Classes\\$proto"
  New-Item -Path $RegPath -Force | Out-Null
  Set-ItemProperty -Path $RegPath -Name "(Default)" -Value "URL:Showrunner Media Studio Protocol"
  Set-ItemProperty -Path $RegPath -Name "URL Protocol" -Value ""
  if (Test-Path $IconPath) {
    $IconKey = Join-Path $RegPath "DefaultIcon"
    New-Item -Path $IconKey -Force | Out-Null
    Set-ItemProperty -Path $IconKey -Name "(Default)" -Value "$IconPath,0"
  }
  $CmdKey = Join-Path $RegPath "shell\\open\\command"
  New-Item -Path $CmdKey -Force | Out-Null
  Set-ItemProperty -Path $CmdKey -Name "(Default)" -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \`"$InstallDir\\showrunner-media-studio.ps1\`" \`"%1\`""
}

$WshShell = New-Object -ComObject WScript.Shell
$StartMenuDir = Join-Path $env:APPDATA "Microsoft\\Windows\\Start Menu\\Programs"
New-Item -ItemType Directory -Force -Path $StartMenuDir | Out-Null
$StartShortcut = $WshShell.CreateShortcut((Join-Path $StartMenuDir "Showrunner Media Studio.lnk"))
$StartShortcut.TargetPath = "powershell.exe"
$StartShortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \`"$InstallDir\\showrunner-media-studio.ps1\`""
$StartShortcut.WorkingDirectory = $InstallDir
if (Test-Path $IconPath) {
  $StartShortcut.IconLocation = "$IconPath,0"
}
$StartShortcut.Description = "AIMVS Showrunner Media Studio"
$StartShortcut.Save()

if ($DesktopShortcut) {
  $DesktopDir = [Environment]::GetFolderPath("Desktop")
  $DesktopLink = $WshShell.CreateShortcut((Join-Path $DesktopDir "Showrunner Media Studio.lnk"))
  $DesktopLink.TargetPath = "powershell.exe"
  $DesktopLink.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \`"$InstallDir\\showrunner-media-studio.ps1\`""
  $DesktopLink.WorkingDirectory = $InstallDir
  if (Test-Path $IconPath) {
    $DesktopLink.IconLocation = "$IconPath,0"
  }
  $DesktopLink.Description = "AIMVS Showrunner Media Studio"
  $DesktopLink.Save()
}

Write-Host "Installed AIMVS Showrunner Media Studio to $InstallDir" -ForegroundColor Green
Write-Host "Launch from Start Menu or run: & \`"$LauncherCmd\`"" -ForegroundColor Cyan
`,
	'utf8'
);

// Per-user Windows uninstaller script (preserves user data unless -PurgeConfig is given)
writeFileSync(
	join(stageRoot, 'uninstall.ps1'),
	`# SPDX-License-Identifier: MIT
param(
  [switch]$PurgeConfig
)
$ErrorActionPreference = "Stop"
$InstallDir = Join-Path $env:LOCALAPPDATA "Programs\\Showrunner Media Studio"
$ConfigDir = Join-Path $env:LOCALAPPDATA "Showrunner Media Studio"
$StartLink = Join-Path $env:APPDATA "Microsoft\\Windows\\Start Menu\\Programs\\Showrunner Media Studio.lnk"
$DesktopLink = Join-Path ([Environment]::GetFolderPath("Desktop")) "Showrunner Media Studio.lnk"

if (Test-Path $InstallDir) {
  Remove-Item -Path $InstallDir -Recurse -Force
  Write-Host "Removed $InstallDir" -ForegroundColor Yellow
}
if (Test-Path $StartLink) {
  Remove-Item -Path $StartLink -Force
}
if (Test-Path $DesktopLink) {
  Remove-Item -Path $DesktopLink -Force
}
foreach ($proto in @("showrunner", "aimvs")) {
  $RegPath = "HKCU:\\Software\\Classes\\$proto"
  if (Test-Path $RegPath) {
    Remove-Item -Path $RegPath -Recurse -Force -ErrorAction SilentlyContinue
  }
}
if ($PurgeConfig) {
  $EnvFile = Join-Path $ConfigDir "env"
  if (Test-Path $EnvFile) {
    Remove-Item -Path $EnvFile -Force
    Write-Host "Removed $EnvFile" -ForegroundColor Yellow
  }
}

Write-Host "Uninstalled AIMVS Showrunner Media Studio. Local workspace and SQLite data were preserved." -ForegroundColor Green
`,
	'utf8'
);

// 3. Zip into versioned + stable unversioned archives
const versionedZip = join(outDir, `${bundleName}.zip`);
const stableZip = join(outDir, `showrunner-media-studio-win32-${arch}.zip`);
rmSync(versionedZip, { force: true });
rmSync(stableZip, { force: true });

if (process.platform === 'win32') {
	run('powershell.exe', [
		'-NoProfile',
		'-NonInteractive',
		'-Command',
		`Compress-Archive -Path '${stageRoot.replace(/'/gu, "''")}' -DestinationPath '${versionedZip.replace(/'/gu, "''")}' -Force`
	]);
} else {
	run('zip', ['-qr', versionedZip, bundleName], { cwd: join(outDir, 'stage') });
}

copyFileSync(versionedZip, stableZip);

for (const archive of [versionedZip, stableZip]) {
	const digest = sha256File(archive);
	const name = archive.split(/[/\\]/u).pop();
	writeFileSync(`${archive}.sha256`, `${digest}  ${name}\n`, 'utf8');
	console.log(`✓ ${name} (sha256: ${digest.slice(0, 16)}...)`);
}

rmSync(join(outDir, 'stage'), { recursive: true, force: true });
