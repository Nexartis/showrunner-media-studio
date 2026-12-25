<!-- SPDX-License-Identifier: MIT -->
# Changelog

All notable changes to **AIMVS Showrunner Media Studio** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.1] - 2026-12-25

### Changed

- **Vite 8 / Rolldown Client Bundle Splitting:** Extracted the pure station registry into `src/lib/studio/stations.ts` (eliminating `[INEFFECTIVE_DYNAMIC_IMPORT]` and Home keyboard-card hydration flash), converted non-default station workspaces, closed-by-default overlays, and `?project=` `StudioWorkspace` to cached dynamic imports while preserving `/` SSR HTML, and added client-only Rolldown `codeSplitting` groups (`vendor-collab`, `vendor-dexie`, `vendor-svelte`).
- **Node.js 22 Cold-Start & ARM64 Native Addon Tuning:** Enabled disk-backed `NODE_COMPILE_CACHE` (`<dataDir>/cache/node-compile-cache`, rejecting `/tmp` `tmpfs` paths) across Linux, macOS, and Windows desktop runtimes; bounded `sharp` libvips concurrency (`MEDIA_STUDIO_SHARP_CONCURRENCY`) and ONNX Runtime `intraOpNumThreads` / `interOpNumThreads: 1` (`MEDIA_STUDIO_ONNX_THREADS`) on multi-core ARM64 hosts; standardized SQLite WAL/NORMAL/`foreign_keys`/`busy_timeout`/`mmap_size` PRAGMAs across all control-plane, profile-bundle, and sidecar maintenance connections.
- **Dev, Test & Packaging Velocity:** Deferred Vite server-only imports in `vite.config.ts`, skipped Tailwind/control-plane host plugins during Vitest, added `optimizeDeps.include` for Playwright dev-server stability, cached ESLint in `.svelte-kit/.eslintcache`, added incremental worker `tsconfig.worker.json`, cached Playwright Chromium in CI, pruned empty `StudioRuntime/node_modules` directories and non-web desktop icons from `StudioRuntime/build/client/assets`, and removed unused `@nexartis/owner-preferences` and `@eslint/compat` dependencies.

### Fixed

- **Non-Blocking Linux VA-API & FFmpeg Hardening:** Converted `/api/health` capability probing to an async cached warm-up triggered at server bootstrap (preventing cold `spawnSync` event-loop stalls against the desktop startup health check), added PID liveness validation to `runWithVaapiLock` so live >30s encodes are never evicted, added `-bf 0` to `h264_vaapi` encoding/probing, and placed `-filter_complex_threads` before `-i` inputs in render/branding workers.
- **OS-Aware ONNX/Whisper Model Paths & Desktop Runtime Parity:** Replaced hardcoded macOS `~/Library/Application Support/Showrunner Media Studio/models/{onnx,whisper}` paths on Linux and Windows with XDG / `LOCALAPPDATA` / `MEDIA_STUDIO_DATA_DIR` resolution, exported `MEDIA_STUDIO_DATA_DIR`, `MEDIA_STUDIO_STORAGE_CONFIG_PATH`, and `MEDIA_STUDIO_ONNX_MODEL_DIR` from `desktop/src/runtime.ts`, resolved `build/client/fonts` fallback in `runtime-host.ts`, and verified VA-API render-node R/W permissions in `desktop/src/server.ts` and `showrunner-studio --status`.
- **Installer, Packaging & Concurrency Integrity:** Fixed `export SHOWRUNNER_BASE_URL=...` shadowing on `--site-url` updates across Linux and Windows installers, added `SingleMainWindow=true`/`StartupNotify=true` and Arch `PKGBUILD` `bash` dependency + `/usr/share/doc` README placement, removed unverified curl auto-install and stray root `deno.lock` from `scripts/run-desktop-tests.mjs`, refactored Show Compiler `/sync-local` onto `mutateCatalog`, and closed concurrent-delete ghost-record and mid-attach HLS-progress CAS bugs in `showrunner-wheel-publish.ts`.

## [1.3.0] - 2026-12-25

### Added

- **Linux & Omarchy First-Class Desktop Packaging:** Unconditional QuickJS compilation on `linux/arm64` for 16 KB-page Apple Silicon / Omarchy hosts (`build:linux:arm64`), hardened Arch/Omarchy `PKGBUILD` (`options=('!strip' '!debug')`, `provides`, `conflicts`, `hicolor-icon-theme`, `--no-preserve=ownership`, versioned `SRCDEST` source names), multi-size hicolor icons (`48x48` through `1024x1024`), `StartupWMClass=com.deno.desktop.showrunner-mediastudio`, Hyprland `focuswindow` class matching, and CI Linux bundle smoke verification.
- **Atomic Linux Installer, Launcher & Diagnostics:** Added atomic staging/swap upgrades with rollback (`data/` always preserved), XDG-compliant data/config roots (`0700` dir / `0600` env file preserving existing keys and `export KEY=VAL` syntax), ownership-verified `/proc/<pid>` process control replacing `pkill -f`, `--status` (version, lockfile, health, Wayland/Hyprland, FFmpeg `drawtext` + VAAPI), `--stop`, `--software-gl`, and `local-doctor.mjs` / `install-studio.sh` Linux WebKitGTK 4.1 + FFmpeg `drawtext` preflight checks.
- **Verified Linux Hardware Media Acceleration:** Added cached R/W device + 1-frame null-mux FFmpeg probing (`linux-hw-probe.ts`), automatic `hevc_vaapi` -> `libx265` and VAAPI/NVENC -> `libx264` software fallback with resilience classification, bounded output FFmpeg threading (`MEDIA_STUDIO_FFMPEG_THREADS`), and relocation of the Linux VAAPI lockfile out of `/tmp` to `XDG_RUNTIME_DIR` / `~/.local/state/showrunner-media-studio` (`0600`).
- **Omarchy Quarter-Tile (`460x380`) & WCAG AA Accessibility Hardening:** Added `Tab`/`Shift+Tab` keyboard focus traps, ARIA landmarks and skip link, WCAG AA `--color-text-faint` (`#92929c`) contrast, `<video onerror>` recovery fallbacks across workspace preview surfaces, and 4-viewport (`390x844`, `768x1024`, `1440x900`, `460x380`) Playwright + Axe (`color-contrast` and `region` enabled) coverage.

### Changed

- **Desktop Bundle Size Optimization:** Pruned Linux CUDA/TensorRT provider binaries (opt-in via `MEDIA_STUDIO_BUNDLE_CUDA=1`), unused browser `onnxruntime-web` WASM, foreign `better-sqlite3` prebuilds/sources, sourcemaps/type declarations, and duplicate `static/fonts` / marketing media while keeping `build/client/fonts` parity across Linux, macOS, and Windows.
- **Desktop Runtime Lifecycle & Isolation:** Decoupled `MEDIA_STUDIO_DISABLE_AUTOPILOT=1` from strict test isolation (`MEDIA_STUDIO_ISOLATED_TEST=1` / `MEDIA_STUDIO_REQUIRE_FRESH=1`), wired WebKitGTK `BrowserWindow` close to clean runtime shutdown with idempotent `SIGTERM -> SIGKILL` escalation, moved Linux runtime `TMPDIR` to disk-backed `<dataDir>/tmp` with `MALLOC_ARENA_MAX=2`, forwarded `SHOWRUNNER_ALLOWED_ORIGINS`/VAAPI/intake/artifact env vars cleanly, expanded self-healing attach allowlisted Studio ports, and replaced unconditional `WEBKIT_DISABLE_COMPOSITING_MODE=1` with opt-in `--software-gl`.
- **WebKitGTK Compositor & Font Polish:** Gated backdrop blur effects under `@media (prefers-reduced-transparency: no-preference)`, removed blur from cursor-tracking overlays, bundled `inter-700-italic.ttf`, and bounded `sharp.cache({ memory: 64, items: 50 })`.

### Fixed

- **Backend Security & Control-Plane Hardening:** Enforced `requireLocalControlPlane` and 32 MiB bounded JSON parsing (`413`) on `/api/local/studio/profile-bundle`, forced autopilot disarm (`enabled: false`, `autoUploadBranded: false`) + Show Compiler cache invalidation on profile import, closed 3 Show Compiler path-containment bypasses (`/files/`, `/contact-sheet`, offline-to-symlink restoration), hardened SIGNAL `open_bundle` against symlink/executable launches and SIGNAL media serving with a strict MIME allowlist + sandbox CSP, hardened download redirect SSRF filtering (IPv6 zone IDs, IPv4-compatible/mapped IPv6, `https -> http` downgrade, 3xx body cancel), and made `showrunner-autopilot` `getSnapshot()` non-blocking with timer cleanup on `stop()`.
- **Concurrency & Data Integrity:** Added `persistRecordIfUnchanged` CAS fencing across wheel-publish reconciliation and channel attach paths, centralized Show Compiler catalog writes under `mutateCatalog` with `STATE_FILE` cache invalidation, protected `programmeMedia.bookends`, `premiereIds`, `premiereChoices`, and legacy `manifest-v2.json` bumpers during offline pruning and station-asset duplicate migration, enabled SQLite `PRAGMA foreign_keys = ON` on branding/attribution databases, and added `build/client/assets/soundroom/wordmark.png` fallback resolution.
- **Brand & Label Client Races & UI Tokens:** Fixed `BrandingReview` autosave/promote/analyze dirty-row preservation and mid-flight keystroke retention, resolved all undefined CSS custom properties in modals/drawers, added `aria-label="Close preview"` and error reset on preview modal re-open, and fixed `.video-frame` viewport height clamping.

## [1.2.0] - 2026-12-25

### Added

- **Resilient Data Store Manager & Zero-Click Storage Recovery:** Added server-side `DataStoreManager` (`online | warming_up | reconnecting | offline | permission_required`) with single-flight macOS SMB auto-reconnect, sleep/wake wall-clock detection, adaptive backoff, TCC permission circuit breaker, live `/api/local/storage/events` SSE stream, and 1-click macOS Privacy & Security deep-link (`Open macOS Privacy Settings`).
- **Self-Healing Channel Attach & Reconciliation:** Added paginated `/airings` reconciliation with 401 token refresh, `200 OK` canonical `playlistDid` confirmation, `preDispatch: true` inline retry preservation, and bounded background attach recovery (`reconcile_only` vs `post`) so operators never get stuck on transient `Attach failed` badges.
- **Unbranded Station Assets Promotion:** Added `POST /station-assets/admit` (with strict media-root containment and video extension allowlist) and 1-click **Move to Unbranded Asset** in Brand & Label so station bumpers and idents move cleanly into Show Compiler without lower-third overlays.
- **Offline Drive Hygiene:** Show Compiler now flags unmounted external-drive clips (`localAvailable`, `playable`, `offlineVolume`), hides unreadable clips by default, and provides 1-click **Remove unreadable** pruning.
- **macOS TCC Usage Descriptions:** Desktop app bundles now embed `NSNetworkVolumesUsageDescription`, `NSRemovableVolumesUsageDescription`, and `NSLocalNetworkUsageDescription` in `Info.plist`.

### Changed

- **Database & SMB Latency Optimizations:** Added SQLite WAL/`NORMAL`/`temp_store=MEMORY`/`cache_size`/`mmap_size` tuning, 9 missing foreign-key indexes, case-insensitive creator email index, 256-entry LRU prepared statement cache, N+1 query elimination in catalog intelligence, bounded concurrency `stat()` probing, 6s working-storage positive TTL + 15s read-only grace window, and 3.5s single-flight mount-table caching.
- **Render-Aware Auto-Pilot & Bounded Pagination:** Background Auto-Pilot intake and downloads automatically yield during active broadcast renders or wheel uploads and resume once settled; Showrunner/OCME source fetches run in parallel with SingleFlight deduplication, bounded caches, and strict protection against caching truncated `partialPagination` results.
- **Client Media & Polling Deduplication:** Deduplicated Show Compiler broadcast polling, lazy-loaded external drive/Master branded summaries, and added epoch-invalidated `/api/branding/media` Range lookup caching with RFC 9110 suffix-range support.

### Fixed

- Fixed SSE listener and `keepAlive` timer cleanup in `/api/local/storage/events`, infinite `$effect` reload guard on storage recovery in `HomeDashboard`, parameterized AppleScript SMB mount invocation, and pre-admit stale-revision checks on station-asset promotion.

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
