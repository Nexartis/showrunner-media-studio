<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Target Architecture: Unified Media Core and Dual Desktop Apps

- **Status:** Accepted by operator (2026-12-02)
- **Scope:** Consolidation of standalone broadcast, branding, clip-generation, and DJ-production tools into one shared media production core powering two native desktop applications under the `Nexartis/` GitHub organization.
- **Supersedes / Extends:** Builds on [ADR-001](../decisions/ADR-001-media-studio-boundaries.md) and [Media Studio 2.0](./media-studio-2.0.md).

---

## 1. Architectural Principle: One Shared Engine, Two Operator Apps

Both broadcast show production and video DJ set production share the same core backend capabilities: deterministic FFmpeg/VideoToolbox rendering, loudness mastering, overlay finishing, AI video/audio generation and fill-in, multi-track audio/video timeline editing, OCME/RIC custody, and native desktop hosting.

Instead of duplicating renderers, timelines, generation routers, state stores, and MCP servers across standalone pages (`:5176`, `:8089`, `:5179`, `:47831`), all shared capabilities live in **five core layers**, while each desktop application owns only its operator workflow, focused station UI, and single stdio MCP facade:

1. **App 1 — AIMVS Media Studio (`Nexartis/musicvideoshow-media-studio`):** Starts with videos uploaded to Showrunner (`musicvideoshow.ai` / `showrunner.link`) and produces the branded, audited, mastered broadcast wheel for `musicvideochannel.ai`.
2. **App 2 — DJ Set & Video Production Studio (`Nexartis/dj-squircle-studio`):** Starts with generating, importing, analyzing, and organizing tracks, mastering/exporting DJ sets, and producing beat-locked video DJ sets and release packages.

### Core Invariants

- **Org Consistency:** All application, SDK, and companion engine repositories live under the `Nexartis/` organization.
- **Single Render Core & Single Control Plane:** Each desktop app runs one SQLite control plane, one FFmpeg/VideoToolbox render core, and one stdio MCP server. Legacy duplicate renderers (`desktop/src/render-bridge.ts`, `mcp/native-compilation-render.ts`) and split JSON/SQLite draft stores are retired.
- **Provider-Neutral Seams:** Model and media vendors (`fal`, Comfy Cloud, Seedance, Aethr) stay behind typed adapter ports and configuration, never leaking into UI routes or timeline contracts.
- **Explicit Authority & Custody:** Paid generation requires explicit spend-ceiling admission; Showrunner, RIC/Registry, and Broadcaster publication require measured QC, human approval, and verified completed-package HLS readiness.
- **Code vs. Media Separation:** Git repositories contain zero bulk media. Both apps operate on user-configured local or external Media Roots (for example, external SSD volumes), eliminating hardcoded workspace paths and repository bloat.

---

## 2. Shared Media Production Core (5 Layers)

### Packaging Strategy

- **Phase 1 (App 1 delivery):** Organize the five layers as internal `packages/*` workspace packages inside `Nexartis/musicvideoshow-media-studio` for fast single-PR iteration while completing App 1.
- **Phase 2 kickoff (App 2 start):** Extract the five packages into `Nexartis/nexartis-media-core` and publish them as `@nexartis/media-*` packages (with `_NEXARTIS-SDKs/` local linking during active co-development).

### Layer Breakdown

| Package | Responsibility |
| :--- | :--- |
| **`@nexartis/media-engine`** | Single FFmpeg / VideoToolbox render and filter-graph core, chunked/resumable rendering, two-pass loudness mastering (`-23 LUFS` broadcast TV / `-14 LUFS` web, `<= -2 dBTP`, explicit H.264 BT.709 color metadata), deterministic finishing/overlay compiler (`src/lib/finishing`: templates, safe areas, fonts, burned-in credits/marks), HEVC browser preview proxy generation, and independent QC (ffprobe stream/GOP/loudness audit, SHA-256 custody, local ONNX safety classifier, source-cut evidence sidecars). |
| **`@nexartis/media-generation`** | Provider-neutral AI video and audio generation + fill-in engine. **Video:** Absorbs `clipsmith` (model catalog, capability-aware `fal` / Comfy Cloud / Seedance adapters, cast/identity locks, first/last-frame continuity pairs, still-to-motion, daily spend ceiling, idempotent batch `render-request/v1`) to power both AIMVS bumpers/idents/fill-in and DJ set visuals. **Audio / DSP:** Adapters for Aethr track generation, `dj-squircle-synth` (Surge XT MCP), Python MIR analysis (`dj_analysis.py`: BPM, key, beat grid, sections), and `dj-squircle-ardour` offline mastering workers (Ozone / x42 DPL / Squircle Drive). |
| **`@nexartis/media-timeline`** | One multi-track A/V timeline engine and Svelte 5 UI primitive kit supporting two clock modes: **(A) Sequential Cue-Clock** (whole-video broadcast cues, opening/bumper/ident/sign-off slots, 15f fade-out / 3f black / 15f fade-in joins, zero-trim enforcement, programming audit overlay) and **(B) Master-Audio Beat-Grid** (continuous audio master clock, beat/bar/section ruler, multi-track video/overlay/motion/audio-ducking lanes, continuity markers). Includes shared `TimelineSurface`, `TimelineRulerHeader`, `PreviewMonitor`, search/replace pickers, keyboard-first undo/autosave, revision fencing, and `DeliveryPanel`. |
| **`@nexartis/platform-ports`** | Sentinel authentication + `showrunner-session-binding/1`, OS Keychain credential custody, Showrunner Content IN/OUT client (downloads + resumable multipart wheel upload + verified HLS completion attestation), OCME/RIC DID binding (`ocme-video-did-binding/v1`), Hamilton integer split-sheet math, SIGNAL research validation client, and `musicvideochannel.ai` schedule/HLS read-back. |
| **`@nexartis/desktop-shell`** | Deno `laufey_webview` native macOS/Windows host (single-instance lock, protocol schemes, VideoToolbox probe, DMG build + Developer ID codesign/notarization), configurable local/external Media Roots, single SQLite control plane + durable idempotent job outbox, and typed stdio MCP server harness. |

---

## 3. Desktop Application Boundaries

### App 1: AIMVS Media Studio (`Nexartis/musicvideoshow-media-studio`)

Consolidates `:5176` stations, the standalone `:8089` broadcast wheel editor (`scripts/dj-sets-*`, renamed to broadcast-wheel domain), and branding CLIs into **5 stations** and **1 stdio MCP (`aimvs-media-studio`)**:

1. **Inbox & Showrunner Sync:** Real Showrunner assignment downloads, branded-library sync, and upload status (retiring preview-only stubs and fixture data).
2. **Brand & Label:** SIGNAL dossier validation, inline title/artist/handle editing, live finishing overlay preview, resumable batch render, and push back to Showrunner Branded Library.
3. **Library & Curation:** Local + Showrunner cloud search, ONNX safety and ffprobe QC badges, bumpers/idents catalog, and source-cut evidence sidecars.
4. **Show Compiler & Multi-Track Editor:** Absorbs `:8089` whole-video cue assembly, Programming Audit, multi-track A/V editing (`@nexartis/media-timeline` Cue-Clock mode), and embedded AI Fill-In / Bumper / Ident generation (`@nexartis/media-generation`). Retires legacy `CompilationWorkspace.svelte` and the standalone `:8089` HTML server.
5. **Master, Deliver & Broadcast:** Two-pass `-23 LUFS` mastering, DID-bound cue sheets and split-sheet verification, versioned Showrunner wheel upload, verified HLS readiness gate, and `musicvideochannel.ai` schedule/preview read-back.

**Companion Web Parity (`showrunner-link`, `musicvideoshow-ai`, `musicvideochannel-ai`):**
- Land `feat/session-binding-receiver` on `showrunner-link` and bring `musicvideoshow-ai` to parity on `/api/showrunner-delivery/*` (including real content-IN downloads and completed-package HLS readiness attestation fixing the premature `ready` race).
- Retire the broken `/showrunner/clipper` iframe route in `musicvideoshow-ai`.
- Respect the `musicvideochannel-ai` production freeze until lifted; consume read-only HLS/schedule status.

### App 2: DJ Set & Video Production Studio (`Nexartis/dj-squircle-studio`)

Built after App 1 is complete and shipped, consuming `@nexartis/media-*` from `Nexartis/nexartis-media-core` with **5 stations**, **1 stdio MCP (`dj-video-studio`)**, and Solunaria's Python MIR (`beat_this`/`mutagen`) + Ardour mastering worker running as a supervised local sidecar behind the Deno/SvelteKit desktop shell:

1. **Track Lab:** Aethr batch track generation, `dj-squircle-synth` pad/stem auditioning, and track import.
2. **Library & Listening Room:** MIR BPM/key/grid analysis and compact keyboard-first review/autosave/undo (ported from `dj-squircle-solunaria`).
3. **Mix, Master & USB:** Ardour/Ozone offline mastering queue (`dj-squircle-ardour` + `dj-squircle-plugins`), independent FFmpeg loudness QC, and direct Rekordbox USB export.
4. **Video DJ Set Editor:** Extracted `DjMixWorkspace` rebuilt on `@nexartis/media-timeline` (Master-Audio Beat-Grid mode), per-track visual recipes, still-to-motion, and embedded `@nexartis/media-generation` (cast locks + first/last-frame pairs). Retires legacy duplicate Comfy/fal bridges.
5. **Render & Release:** Shared chunked FFmpeg renderer (`-14 LUFS` web / `-23 LUFS` TV), split-sheet generation, and OCME/Soundroom/Showrunner/YouTube/X release packaging.

---

## 4. Repository Consolidation and Retirement Map

- **`clipsmith`:** Absorb generation catalog, router, cast locks, first/last-frame pairs, spend ceiling, and `render-request/v1` into `@nexartis/media-generation`, then retire standalone app (or keep as a thin wrapper only if needed).
- **`solunaria-ardour`:** Delete exact duplicate checkout; standardize on `Nexartis/dj-squircle-ardour`.
- **`ai-music-video-show-broadcast-builder`:** Relocate active `source-media/_Bumpers` to a configured Media Root; archive or purge legacy `audits/` dumps (25.4 GB).
- **`_WORKSPACE-DOCS/DJ-SQUIRCLE-SOLUNARIA/collection/`:** Reconcile the four unported backend intake modules back into git and separate application code from the 15 GB audio library via configurable `SOLUNARIA_DATA_DIR`.
- **Desktop bundles:** Clean up stale `/Applications/Showrunner-MediaStudio.app.backup-*` directories once signed/notarized App 1 builds ship.

---

## 5. Delivery Sequence

1. **Phase 0 — This Weekend's Broadcast (Immediate):** Repair `musicvideoshow-media-studio` git desync, verify live Showrunner/SIGNAL/storage readiness, execute this week's download → brand/label → compile/audit/master → Showrunner/HLS/broadcaster run, and log operational friction as Phase 1 acceptance criteria.
2. **Phase 1 — Shared Core + App 1 Complete (`AIMVS Media Studio`):** Extract the 5 workspace packages, retire duplicate renderers, consolidate `:5176` + `:8089` + CLIs into the 5 stations and 1 MCP, land Showrunner delivery IN/OUT + HLS package attestation, and ship signed `AIMVS Media Studio.app`. Exit gate: one complete weekly broadcast run end-to-end inside the desktop app.
3. **Phase 2 — Shared Core Extraction + App 2 (`DJ Set & Video Production Studio`):** Extract `packages/*` to `Nexartis/nexartis-media-core`, reconcile Solunaria code/data drift, migrate `DjMixWorkspace` onto `@nexartis/media-timeline` + `@nexartis/media-generation` with the supervised Python MIR/Ardour sidecar, and ship `DJ Set & Video Studio.app`.
