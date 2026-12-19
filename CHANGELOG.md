<!-- SPDX-License-Identifier: MIT -->
# Changelog

All notable changes to **AIMVS Showrunner Media Studio** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-18

### Added

- Open your inbox, saved shows and review queue from Production Home. A silent, chaptered tour walks through the workflow.
- Choose verified working storage for downloads, renders, compilation drafts and research assets. Studio keeps credentials and local databases on the workstation.
- Manage hourly intake from Settings on workstations linked to a director review service. Each workstation needs its own service connection.

### Changed

- Review pending labels, corrections and videos awaiting a render separately. A corrected preview keeps its review flag until the editor changes it.
- Navigate the consolidated production and editorial tools with the keyboard, including in compact windows. Existing workspace links still open their destinations.
- Reuse video metadata for unchanged files and recheck the identity of slow network volumes.

### Fixed

- Keep audio-only masters out of video review. Linked director workstations also protect preview-only originals and their duplicates.
- Retain upload tags and creator identity, keep the platform in sync with the label, and reject incomplete render selections.
- Preserve previous renders and require matching publication evidence before cleanup.

## [1.0.0] - 2026-12-11

### Added
- **MIT Open-Source Release Readiness:** Re-licensed to MIT, replaced private registry dependencies with self-contained MIT local contracts/adapters, added `THIRD-PARTY-NOTICES.md`, `CODE_OF_CONDUCT.md`, `.github/` community templates, and `pnpm run audit:oss`.
- **1-Click AEAD Pairing & Custom Showrunner Support:** Added ephemeral AES-256-GCM 1-click pairing (`http://127.0.0.1:5180/?pair=1#site=...&code=...&k=...`), `ShowrunnerPairingModal`, persisted custom Showrunner origin trust, and `SHOWRUNNER_ALLOWED_ORIGINS`.
- **Cross-Platform Packaging & Release Workflow:** Standalone macOS `.dmg` (no external workspace dependency), Linux/Omarchy `.tar.gz` + `PKGBUILD`, Windows 11 self-contained `.zip` (`install.ps1` / `uninstall.ps1`), reproducible source `.zip`, turnkey `install-studio.sh`, and `.github/workflows/release.yml`.
