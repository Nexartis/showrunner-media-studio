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

---

## 6. Verified App 1 Consolidation and Parity Checklist

Audited line-by-line against `HEAD 4957b40e` prior to Stage C consolidation so zero live UI/UX, API, or MCP capability is lost when retiring standalone servers.

### 6.1 12-Station to 5-Station Shell Mapping

| Target Station | Hotkey | Absorbs / Mounts | Retires / Replaces |
| :--- | :---: | :--- | :--- |
| **`inbox`** (Inbox & Showrunner Sync) | `Alt+1` | `HomeDashboard` real KPI probes, `ShowrunnerWorkspace` (`submissions`, `ingest`), upgraded `ReviewQueue` (non-fixture revisions) | `HomeDashboard` standalone station, `src/lib/showrunner/store.ts` (`INITIAL_*` fixtures), preview-only `showrunner-downloads-panel.svelte` & `showrunner-team-panel.svelte` |
| **`branding`** (Brand & Label) | `Alt+2` | `BrandingReview` (SIGNAL validate, inline edit, batch rebrand) + `FinishingWorkspace` (Overlay/Template Designer tab) | — |
| **`library`** (Library & Curation) | `Alt+3` | `CurationWorkspace` + `showrunner-branded-library` + `:8089` 4-mode catalog/crate/metadata/corrections drawer | — |
| **`compiler`** (Show Compiler & Multi-Track Editor) | `Alt+4` | `CompilationWorkspace` (using shared `TimelineSurface`, `MonitorFrame`, `InspectorHost`) + `:8089` running-order/Programming Audit/Render Queue + embedded AI Fill-In / Bumper Studio drawer (`StudioWorkspace` + `dj-sets-fill.ts`) + `AgentStudioCoPilot` | Standalone `:8089` HTML/Node server (`scripts/dj-sets-editor-server.mjs`, `dj-sets-editor.html`, `dj-sets-player.html`, `dj-sets-ui.{js,css}`), `?demo=1` fixtures |
| **`master`** (Master, Deliver & Broadcast) | `Alt+5` | Unified `FinalReviewModal` + `/final-review` + `showrunner-splitsheets-panel` using shared `DeliveryPanel` + AIMVS-native `/api/local/delivery/{deliver,submit}` + `:8089` Track List / Publish Handoff & Versioned Delivery Package | Standalone `FinalReviewModal` and `/final-review` page (converted to 307 redirect to `/?station=master`) |
| **Settings** (Gear / Utility) | `Alt+9` | `ProviderSettingsPanel` (remove hardcoded `"Back to DJ Mix"` link), `ShowrunnerSettings` OCME Registry & Split controls + live desktop runtime diagnostics | Disabled placeholder sections (`macOS Desktop Hooks`, `Render Defaults`, `Audio DSP Defaults`) |

- **Legacy URL / Protocol Aliases:** `home`/`command`/`intake`/`downloads`/`review` → `inbox`; `curation` → `library`; `compilation`/`studio` → `compiler`; `final-review`/`splitsheets` → `master`; `dj-mix`/`publishing` remain URL-addressable in Phase 2 quarantine.

### 6.2 `:8089` Feature Parity Requirements (Zero Regression)

- **16 HTTP Endpoints Absorbed into SvelteKit (`/api/local/show-compiler/*`):** `/api/catalog`, `/api/manifest`, `/api/state` (`GET` + `PUT` full replace & optimistic `updates` merge), `/api/compilations` (`POST`), `/api/plan` (`GET`/`POST` with `rotateBumpers`), `/api/programming-audit`, `/api/operator-actions`, `/api/corrections` (`GET`/`PUT` with server SHA-256 stamp & 409 conflict), `/api/showrunner-library` (4 modes: Local, Published, Private with cookie-rotation persistence via `dj-sets-showrunner-session.mts`, Cached), `/api/showrunner-library/download` (`POST`/`GET` serial queue + SHA-256/ETag verification + automatic HEVC→H.264 browser preview transcode), `/api/showrunner-playlist` (JSON + Excel-safe CSV + `handoff=1`), `/api/delivery-package` (`POST` immutable `delivery-versions/<compId>/<sha256>/`), `/api/render` (`POST` broadcast & review modes + `dryRun`), `/api/render-queue` (`GET`/`DELETE` soft archive), `/api/render-job` (`GET` `ps`-verified detached runner status), and Range-capable allowlisted `/media` streaming.
- **18 MCP Tools Unified into `mcp/server.ts`:** All 18 `dj_sets_*` tools (including `dj_sets_create_compilation`) with revision/digest fencing and `confirm: true` gates before retiring `scripts/dj-sets-mcp.mjs`.
- **Operator UX Parity:** Inline Popover Picker (5 cue kinds: Music video, Interlude bumper, Opening, Premiere ident, Show sign-off), drag-swap/cross-comp move/catalog drop, Working Crate (`localStorage`), 700ms debounced autosave + `sessionStorage` reload recovery + side-by-side Conflict Modal, inline & slide-over Metadata/Review drawer, Programming Audit blockers vs non-blocking repeat warnings, two-pass `-23 LUFS` / `-14 LUFS` mastering with explicit BT.709 H.264 metadata, and dual/pop-out player (`Current order`, `Review render`, `Last render`).

### 6.3 Desktop Standalone Fix, App 2 Quarantine & Gate Guards

- **Single Desktop App Packaging (`scripts/install-desktop.sh`):** Mirror `desktop/package/build-dmg.sh` by running `node scripts/desktop-runtime.mjs --verify` (`STUDIO_ADAPTER=node`) and copying `StudioRuntime` + `node` into `<App>.app/Contents/Resources/StudioRuntime` so launching `/Applications/Showrunner-MediaStudio.app` directly never hits `bundled_runtime_absent`. Ensure `desktop/src/runtime.ts` passes `MEDIA_STUDIO_TENANT_REF` and FFmpeg paths cleanly.
- **Render Core Safety Guard:** `desktop/src/render-bridge.ts` is retired. `mcp/native-compilation-render.ts` remains live (called by `/api/compilation/render`, `/api/compilation/finalize`, 3 MCP tools, 3 scripts, 7 test suites) and must NOT be deleted until a unified renderer replaces all callers behind `MediaCompilationRenderPort`.
- **App 2 Quarantine (Phase 2):** Keep `DjMixWorkspace.svelte`, `PublishingWorkspace.svelte`, `/dj-mix-motion`, all 18 `/api/local/dj-mix/*` routes, and all 29 `media_dj_mix_*` + 5 `media_publishing_*` + 2 `media_library_*` MCP tools untouched and passing until Phase 2 extraction. Decouple Station 5 delivery into AIMVS-native `/api/local/delivery/{deliver,submit}` without modifying `/api/local/dj-mix/{deliver,submit}`.
- **PR #44 Deletion Dispositions Gate:** Full Stage C retirement of preview stubs and standalone `:8089` files removes ~19 source files (~13,000 LOC), crossing the Large Deletion threshold (`>20 files` or `>1,000 lines`). PR #44 must carry a complete `## Deletion Dispositions` section and operator approval prior to push/merge.

---

## 7. Phase 2A Shared Core & ClipSmith Absorption Status

Completed inside `Nexartis/musicvideoshow-media-studio` (`packages/*`) ahead of Phase 2B extraction into `Nexartis/nexartis-media-core` and App 2 (`Nexartis/dj-squircle-studio`):

- **`@nexartis/media-engine` (`packages/media-engine`):** Ratified `-23 LUFS` broadcast TV and `-14 LUFS` web loudness mastering profiles, compliance evaluator, two-pass `loudnorm` filter builder, and `MediaCompilationRenderPort` / `BroadcastQcVerdict` contracts.
- **`@nexartis/media-generation` (`packages/media-generation`):** Absorbed ClipSmith's 14-model capability catalog, per-model `fal` input mapper (`tail_image_url` / `last_frame_url` / `end_image_url`), intent router, batch shot planner, injectable Cast & First/Last-Frame Pair stores, daily spend-ceiling ledger, atomic TTL idempotency store, injectable `fal`/`comfy`/`seedance` adapters + spend-guard chokepoint, and App 2 audio/DSP worker ports (`AudioMirAnalysisPort`, `ArdourMasteringPort`, `SynthAuditionPort`). Wired live into `/api/local/clip-generation/{models,plan,cast,pairs}` and 3 unified MCP tools (`media_generation_catalog`, `media_generation_route_plan`, `media_generation_continuity_assets`; total unified MCP surface: `93` tools).
- **`@nexartis/media-timeline` (`packages/media-timeline`):** Dual-clock primitives supporting Mode A (`sequential-cue` with 15f/3f/15f broadcast cadence and zero-trim solver) and Mode B (`master-audio-beat-grid` with beat/bar conversion, grid snapping, and active-layer resolution), plus optimistic `409` revision fencing.
- **`@nexartis/platform-ports` (`packages/platform-ports`):** Exact Hamilton largest-remainder integer basis-point split-sheet allocator (`10_000` bps) and typed Showrunner / OCME DID / SIGNAL / Broadcast readback ports.
- **`@nexartis/desktop-shell` (`packages/desktop-shell`):** Configurable `NEXARTIS_MEDIA_ROOTS` confinement with symlink-escape refusal (`403`) and offline detection (`404`), supervised sidecar health contracts, and typed MCP envelope helpers.
