# DJ Sets — Consolidated Composition Tool Roadmap

- **Date:** 2026-11-26
- **Status:** Draft v2 — adversarially reviewed; corrections applied (not yet landed)
- **Operator:** Tony
- **Scope:** Showrunner Media Studio (`Nexartis/musicvideoshow-media-studio`), Solunaria local app (`tony-nexartis/dj-squircle-solunaria`), Showrunner (`Nexartis/showrunner-link`), playout (`musicvideochannel-ai`), generation (`clipsmith`)
- **Goal:** Make **DJ Sets** the best-in-class audio+video composition tool; consolidate duplicate composition surfaces; add a curator page, sensitivity analysis, exact-30:00 assembly with generated fill, final split sheets, and Showrunner download/upload automation.

---

## 0. Branch currency (verified 2026-11-26)

| Repo | Branch | vs origin | Working tree |
| :-- | :-- | :-- | :-- |
| `musicvideoshow-media-studio` | `feat/media-studio-refactor-train` | **0 ahead / 12 behind** | **11 modified + 10 untracked = 21** |
| `dj-squircle-solunaria` | `neo/private-desktop-import` | 0/0 vs `origin/neo/private-desktop-import` (no upstream set) | clean |
| `solunaria-ardour` | `neo/private-license-review` | 0/0 | clean |
| `showrunner-link` | `feat/session-binding-receiver` | 0/1 | clean |
| `clipsmith` | `main` | **5 ahead** (unpushed) | clean |
| `musicvideochannel-ai` | `dev` | 0/0 | clean |

**Media Studio is NOT on the latest upstream and carries uncommitted work.**

Snapshot taken: `.ozzydev/tmp/audit-20261126/media-studio-dirty.patch` (42,375 bytes, asserted non-zero) covers the **11 tracked-modified** files only. The **10 untracked** files (incl. `src/lib/compilation/timeline.ts`, `DjMixAudioTimeline.svelte`, `ProductionClipTiming.svelte`, `picture-keyframe-edit.ts`, `production-clip-edit.ts` and their tests) are **not yet in the patch**. **M0 must `git add -N` and re-snapshot the untracked set before any rebase** — those are the bytes M1 intends to port.

**Sync is a rebase, not a fast-forward.** The branch is 0-ahead, so committing the dirty slice creates divergence (you gain 1, origin has 12). The 12 upstream commits touch **6 of the 11 modified files** — `e2e/dj-mix-workspace.spec.ts`, `mcp/native-dj-mix-render.ts`, `DjMixProductionPanel.svelte`, `DjMixWorkspace.svelte`, `dj-mix-editor.ts`, `tests/unit/dj-mix-editor.test.ts` — so the rebase is a **guaranteed conflict on the core DJ-mix slice**, not a clean land. Plan it as conflict resolution, not hygiene.

`clipsmith` has 5 unpushed commits that need disposition before anything assumes its state.

---

## 1. Executive summary

The Media Studio is a real, capable local NLE, but composition is **split across two schemas and two stations** (`compilation` and `dj-mix`), with duplicated timeline/monitor/inspector/render code. Neither station can do the operator's core new job: **build a 30:00 compilation from N ordered branded clips and generate fill-ins to exact length**.

The DJ-mix lane is structurally the better foundation: it already owns a master clock, frame-exact tiling, transitions with alignment, pre/post-rolls, layered production, generation linkage, split sheets, and deliverables. **Decision: promote `dj-mix` to the single `DJ Sets` tool; fold compilation's ordered-clip sequence into it; retire the duplicate renderers only after the desktop is re-routed.**

Everything else the operator asked for is **missing today**, not merely rough:
- No video **curation page** (search/filter exist in fragments; sort and drag-to-compilation-order do not).
- **No sensitivity/NSFW analysis** (only fal's remote safety flag and a hand-set `explicit`).
- **No thumbnails/posters** anywhere in intake/branding (a human cannot visually review).
- **No exact-duration or fill-to-30:00 engine** (duration is emergent; Comfy is DJ-mix-only, per-beat, ≤9.7 s).
- **No Media Studio → Showrunner transfer** (upload/download is handoff/manual; `showrunner-link` has real presign/download but Media Studio never calls it).

---

## 2. Audit findings (6 parallel lanes, evidence-backed; adversarially re-checked)

### 2.1 Screens & DRY
- One SPA page; stations selected by `?station=` (`ShowrunnerMediaStudio.svelte:27-88`, switch `:690-746`). 10 stations live; **Command Palette declares only 9 and omits `dj-mix`** (`CommandPalette.svelte:29,34-77`; `grep -c dj-mix` = 0). Drift confirmed.
- **Two near-identical timeline rulers** (`TimelineRuler.svelte` vs `compilation-workspace/compilation-timeline-ruler.svelte`); compilation re-implements `PreviewMonitor` (`CompilationWorkspace.svelte:1360-1458`).
- Safe-area/vignette/overlay chrome duplicated in 3–4 places; inspector shells and clip-edit gesture logic duplicated 3×.
- Compilation is mounted twice (station + inside Clip Studio), with dead internal doors in the nested copy (`StudioWorkspace.svelte:1502`).
- Fixtures presented as data in Command: Team + Downloads seeded from `INITIAL_*` in `ShowrunnerWorkspace.svelte` and `src/lib/showrunner/store.ts:21,232`; only `contentItems` refresh live (`ShowrunnerWorkspace.svelte:90-121`). Honest labels exist but the fake queue still renders.
- Demo/hardcoded paths in production component (`CompilationWorkspace.svelte:105-159`), synthetic waveform bars in the audio lane (`compilation-timeline-tracks.svelte:180-190`).

### 2.2 Compilation vs DJ-mix engine
- Two schemas: `aimvs-compilation-draft/v1` (ordered `clips[]`, clip-chain audio, **no audio master**) vs `aimvs-dj-mix-draft/v1` (required audio master, `tracks[]`, `visual.regions[]`, `production.videoLayers[]`, `program.preroll/postroll`, branding, finishing).
- **Duration:** compilation = sum of clips minus transitions (`draft.ts:197-205`); dj-mix = last audio offset+duration. **No `targetDuration`/fill/pad symbol exists** (grep confirmed empty). No gap solver; `story.ts:128-153` only *flags* gaps.
- Transitions: 22 xfade types both lanes, but the models differ (compilation per-clip `transitionToNext` vs dj-mix per-region transition with `align`). **M1 must define one transition model.**
- Pre/post-roll: DJ-mix only (`production.ts:160-164`, rendered `native-dj-mix-render.ts:852-857`); compilation has none.
- Intro/outro: `src/lib/dj-mix/contracts.ts:226,232` is a **schema-only dead surface**, never read by any renderer.
- Render: **single-pass, `-threads 1`, 3600 s ceiling** (`render-core.ts:305`, `native-dj-mix-render.ts:427,990-991`, `render-options.ts:18`). No chunk/resume. 30-min 1080p is at/over the kill wall.
- Duplication: ~200–260 lines structurally duplicated between the two MCP renderers and ~545 lines re-implemented a third time in `desktop/src/render-bridge.ts`; 3 drawtext implementations + 1 ASS engine.
- Split sheet (DJ-mix): duration-weighted, Hamilton largest-remainder, target **100.0000 within ±1 unit (±0.0001%)**, hard `dj_mix_split_total_unbalanced` beyond that (`split-sheet.ts:66-67,85,227-242`). Not bit-exact 100; the tolerance is deliberate.

### 2.3 Solunaria local app
- Python `ThreadingHTTPServer` (`backend/server.py`) + React/Vite frontend; loopback `127.0.0.1:47831`; SQLite `data/library.sqlite3`. Views: Library, Sets, Mixes, Catalog, Legacy, Study, Mastering, USB sync, Techniques.
- Rich audio analysis: waveform/RMS/EBU R128, Beat This grid/tempo, Essentia key, DJ screening. **No video.**
- Media Studio only reads Solunaria's **track library** (`/api/studio/catalog`, `library-connector.ts:36-37`). **It cannot read a Solunaria mix**; mix import is by absolute path with re-hash (`dj-mix-import.ts`).
- Duplication: mix custody/import, tracklist authoring, waveform/onset/RMS, and the visual-recipe schema exist in both apps.
- `solunaria-ardour` and `dj-squircle-ardour` are the same Ardour fork at the same HEAD; `dj-squircle-ardour` is the push-enabled canonical clone.

### 2.4 End-to-end workflow
| Step | Status | Evidence |
| :-- | :-- | :-- |
| Collect branded/labelled week | Partial/manual | `branding-inventory.ts:106,306`; downloads preview-only `showrunner-downloads-panel.svelte:16-31` |
| Curate (filter/search/sort/drag) | Partial | search/facets `ShowrunnerWorkspace.svelte:132-240`; **order is button-based** `compilation-timeline-tracks.svelte:125,139` |
| 30:00 build + generated fill | Missing | no target duration; Comfy DJ-mix-only, ≤9.7 s |
| Editor pre/post/transitions | Partial | DJ-mix pre/post rolls; compilation none |
| Final split sheets | Partial | DJ-mix JSON exact within tolerance; compilation panel partial; no CSV/PDF; not in finalize handoff |
| Showrunner download/upload automation | Missing | handoff `status:'handoff_ready'`, `requires:['showrunner_session']` (`finalize/+server.ts:324-325`); no transfer |

### 2.5 Split sheets & Showrunner transfer
- **Four split-sheet surfaces, no single path:** DJ-mix JSON (100.0000 ±0.0001%) · compilation panel (partial, identity-gated and locked) · creator `/submit` sheet (Registry, integer shares, client CSV only) · Showrunner consumption (read-only projection).
- `showrunner-link` has: GET uploads feed (curation), per-item presigned download, session-binding receiver (`GET /api/session-binding`), wheel transcode, playlist publish with Idempotency-Key. **Missing:** a machine upload-ingest POST, batch download/transfer job, split-sheet read/write/export endpoint, upload/download receipts.
- `uploads/+server.ts` is **GET-only** (validated): a curation feed, not an ingest route.
- Media Studio **already implements the session-binding client** (`src/lib/server/showrunner-binding.ts`), so M6 reuses/verifies it rather than building it.

### 2.6 Curation / sensitivity / Comfy / temp apps
- Curator-like UI exists in fragments: BrandingReview search+filters (no sort, no thumbnails, dot instead of poster); Solunaria has the best pattern (facets + sort + pointer-drag reorder + saved playlists) — for audio only. Broadcaster has drag-to-schedule.
- **No NSFW/porn/gore classifier, no policy verdict, no poster/contact-sheet** anywhere. Only `enable_safety_checker` delegated to fal (`dj-mix-fal-bridge.ts:124,145,155`) and a manual `explicit` flag.
- Comfy: 3 registered workflows, deep service/routes/MCP — but **per-beat, seed-image-bound, ≤9.7 s, DJ-mix only** (`dj-mix-comfy-registry.ts:365`, maxFrames 233 @ 24 fps); compilation has no generation seam. Aethr is a declared provider with **no server implementation** (dead enum).
- `clipsmith` is a separate generation studio; its Comfy adapter is dead (`providers-extra.ts:24`) and Media Studio has zero references to it. `core-cubi-creator-v1` (tenant platform) and `musicvideochannel-ai` (playout) are not foldable; they are UX precedents.

---

## 3. Target architecture

### 3.1 Ownership boundaries (do not blur)
- **Solunaria** = canonical audio library: track/version/hash, DJ screening, key/BPM/grid, mixing, mastering, USB export. Stays separate.
- **DJ Sets (Media Studio)** = canonical audio+video **composition**: ordered clips, master clock, visuals, overlays, pre/post rolls, exact-duration assembly, generation, split sheets, render.
- **Showrunner (`showrunner-link`)** = tenant distribution + transfer: presign download, upload ticket, playlist/HLS, evidence. Owns bytes in transit; Media Studio never stores Showrunner bytes.
- **Playout (`musicvideochannel-ai`)** = broadcast runtime. Consumes only.

### 3.2 DRY consolidation matrix
| Item | Decision |
| :-- | :-- |
| `compilation` + `dj-mix` stations | **Merge into one `DJ Sets`** |
| Canonical engine home | `src/lib/dj-mix/*` + `mcp/native-dj-mix-render.ts` |
| Ordered-clip sequence | Port `src/lib/compilation/timeline.ts` into a first-class `sequence` layer of DJ Sets |
| Shared primitives to extract | `TimelineSurface` (ruler+ticks+playhead+zoom), `Monitor` (adopt `PreviewMonitor`), `InspectorHost`, `DeliveryPanel`, one draft-revision gate |
| Transition model | One model (DJ-mix per-region w/ `align`) absorbs compilation `transitionToNext` |
| Duplicate renderers | **Re-route desktop first (M1b)**, then delete `mcp/native-compilation-render.ts` (13 source importers + 8 tests) and `desktop/src/render-bridge.ts` (imported by `desktop/src/server.ts:9`, `desktop/test/desktop.test.ts:18`); keep `render-core.ts`/`filter-graph.ts` as the only ffmpeg layer |
| Drawtext engines | Collapse to `compileOverlayStages` + ASS; remove inline drawtext + station-bug copies |
| `downloads` station | Retire; fold parked panel into Command |
| Nested Compilation in Clip Studio | Remove |
| `?demo=1` hardcoded clips | Move behind a dev-only fixture route; delete hardcoded dev paths |
| Intro/outro dead schema | Implement through `compileOverlayStages`, or remove (`dj-mix/contracts.ts:226,232`) |
| `clipsmith` | Fold generation into Media Studio service (or reduce to the MCP generation service); delete dead Comfy adapter; wire the handoff |
| `aethr` provider enum | Wire to Solunaria's Keychain client or delete |
| Acknowledgements | Keep Branding/Label Review, Intake, Review Queue, Settings, Home separate |

### 3.3 Naming
Rename the station **DJ Mix → DJ Sets** everywhere (registry, palette, docs, routes alias `?station=dj-sets` with `?station=dj-mix` redirect). Fix the Command Palette to source from the single `STATIONS` registry (no second list).

---

## 4. Target workflow (operator journey)

1. **Collect** — point DJ Sets at this week's branded folder (`MEDIA_STUDIO_INCOMING_ROOT`); enumerate with manifest + ffprobe + poster thumbnail.
2. **Curate** — one page: filter (artist/genre/label/platform/status/safety), search, sort; **drag into an order**; saved as a durable sequence. Safety badges and a "needs review" facet.
3. **Analyse** — technical (duration/res/fps/audio/loudness/black frames) + contextual (NSFW/gore/sensitive) run on ingest; verdicts stored; curator overrides recorded with reason.
4. **Assemble to exactly 30:00** — target-duration planner lays the ordered clips, computes gaps, and requests generated fill for each gap (Comfy/Clipsmith), loops stills, or trims — then **asserts final tiling == target frames**. (Feasibility gate in M4 below — not assumed.)
5. **Edit** — DJ Sets timeline: pre/post rolls, transitions, overlays, branding suppression for already-branded clips, track/credits.
6. **Split sheet** — final, duration-weighted, 100.0000 ±0.0001%; export JSON **and CSV**; a second Hamilton pass for Registry integer shares.
7. **Deliver** — chunked/resumable 1080p render; upload to Showrunner via a machine lane with idempotency + receipt; batch download into intake; status polling; playlist handoff.

---

## 5. Milestones (each has an evidence gate)

### M0 — Branch hygiene (blocking)
- `git add -N` and **re-snapshot the 10 untracked files** into `.ozzydev/tmp/audit-20261126/` (assert non-zero).
- Commit the dirty slice, then **rebase onto `origin/feat/media-studio-refactor-train`** (not FF). Resolve the expected conflicts on the 6 overlapping DJ-mix files.
- Dispose of `clipsmith` 5 unpushed commits; FF `showrunner-link` (1 behind).
- **Exit:** all three repos clean at their live working head; CI green on the landed head; no untracked byte unsnapshotted.

### M1 — Consolidation foundations (DJ Sets scaffold)
- Extract `TimelineSurface`, `Monitor`, `InspectorHost`, `DeliveryPanel`; make Compilation use them.
- Port `compilation/timeline.ts` into DJ Sets `sequence` layer; define **one transition model**; add a `branded` per-clip flag that suppresses the global watermark.
- Fix station registry/palette; rename DJ Mix → DJ Sets.
- **Exit:** one Composition entry; no duplicate ruler/monitor/inspector; svelte-check 0/0; unit + e2e green.

### M1b — Desktop re-route (gate before deleting renderers)
- Route the Deno desktop through the shared renderer; keep `desktop/src/server.ts` + `desktop/test/desktop.test.ts` green in the separate `desktop/deno.json` check.
- **Exit:** desktop native tests pass against the shared renderer; only then delete `render-bridge.ts` / `native-compilation-render.ts`.

### M2 — Curation page
- New `?station=curation`: server-side filter/search/sort (reuse BrandingReview inventory + Solunaria facet UX + Showrunner uploads query shape), poster thumbnails (ffmpeg extract once, cached by SHA), **drag-to-order**, and a **durable sequence schema** (versioned, revision-fenced).
- **Exit:** curator can filter/search/sort, drag N clips into order, save/reload across restarts; e2e covers reorder persistence.

### M3 — Technical + sensitivity analysis
- Technical pass: duration/res/fps/audio/loudness/black-frame/thumbnail. Contextual pass: NSFW/gore/sensitive classifier with verdict schema, confidence, provider, override+reason, and a **policy threshold table** (`clear | needs_review | blocked`) and refusal class.
- **Exit:** every ingested clip has technical + safety verdicts; a "safety: needs review/blocked" facet drives curation; no clip reaches assembly without a verdict.

### M4 — Exact-30:00 assembly + generated fill
- **Feasibility gate FIRST:** measure whether Comfy (max 233 frames @24 fps ≈ 9.7 s) + loops/stills/trims can produce a deterministic 30:00 (54,000 frames @30 fps) without drift; record numbers. If not, specify the longer-form workflow or loop strategy before building.
- `src/lib/dj-mix/assembly.ts`: target-frames planner, gap solver, per-gap strategy (generate/loop/trim), fill QC, deterministic final-length proof, refusal `dj_sets_target_duration_mismatch`.
- Wire generation (Comfy/Clipsmith) to the **compilation** lane, not just DJ-mix beats; expose per-gap quote.
- **Exit:** a 30:00 comp from this week's branded clips renders at **exactly 1800.000 s** (frame count asserted), with generated fills reviewed; refusal if off-target.

### M5 — DJ Sets editor
- Pre/post rolls, transitions, overlays via one engine, intro/outro implemented or removed, credits.
- **Exit:** pre/post/transitions editable and rendered; overlay output matches preview; ghost surfaces deleted.

### M6 — Split sheet + Showrunner delivery port
- Final split sheet in DJ Sets finalize; JSON + CSV; **integer-share Hamilton pass** so a 1,000,000-unit sheet maps to Registry integer shares summing exactly; evidence.
- `showrunnerDeliveryPort`: upload ticket, batch download, status poll, receipts, idempotency; **reuse the existing** `showrunner-binding` client and the `GET /api/session-binding` receiver, verify end-to-end.
- Machine upload-ingest POST + service credential is a **prerequisite** (see §7).
- **Exit:** a finished comp uploads to Showrunner and is readable back; a Showrunner batch downloads into intake; both carry idempotent receipts.

### M7 — Long-form render + hardening
- Chunked/resumable render (no `-threads 1`, no 1 h ceiling), progress events, resume-after-kill.
- **Exit:** a 30-min render survives a forced kill and resumes; measured throughput recorded; full validate green; one PR to `dev`, deployed to dev, deploy readback.

---

## 6. Agent interface updates (as we build)
- **MCP tools:** add `media_curation_list` (filter/search/sort), `media_clip_analyze` (technical+safety), `media_dj_sets_assemble` (target duration), `showrunner_transfer_upload|download|status|receipt`, `showrunner_split_sheet_export`. Rename `media_dj_mix_*` → `media_dj_sets_*` with aliases.
- **Sequence + policy schemas:** versioned saved-curation-order schema; safety-policy threshold schema.
- **Skills/docs:** update `dj-mix-workflow.md` → `dj-sets-workflow.md`; add a curation/sensitivity section; update the weekly runbook to the automated transfer path; correct stale roadmap claims (source is authority).
- **Agent surface:** rebuild the studio MCP snapshot and reload the host before claiming new tools (existing runbook pattern).

---

## 7. Operator decisions vs system decisions
**Genuinely operator-owned:**
1. **Sensitivity provider privacy posture** — local-first model vs hosted API (data leaves the machine?).
2. **Showrunner upload credential** — whether a service token can be provisioned for unattended upload (blocks M6 if not).
3. **Landing order** — confirm the rebase/conflict resolution order for the 12-commit pull + dirty slice.

**System decisions (recommended defaults; no operator picker needed unless they disagree):**
4. Fill generation engine: Comfy for deterministic loops/short fills, Clipsmith for hero generation, per-gap quote; measure in M4.
5. Exactness contract: 30 fps, 54,000 frames, frame-exact assert.
6. Sensitivity default thresholds: `blocked` on high-confidence sexual/gore; `needs_review` on low confidence; curator override logged.

---

## 8. Validation record (this document)
Cross-checked against source on 2026-11-26, then **adversarially reviewed and corrected**:
- Exact-duration symbols absent — confirmed `grep` empty.
- No NSFW classifier — confirmed (only key-redaction + fal flag).
- Compilation reorder is button-only — confirmed `onMoveClip` at `:125,139`.
- Split sheet target 100.0000 **within ±1 unit (±0.0001%)** — corrected (`split-sheet.ts:66-67`).
- Finalize handoff `requires:['showrunner_session']`, no `splitSheet` — confirmed.
- Command Palette omits `dj-mix` — confirmed (`grep -c dj-mix` = 0).
- `showrunner-link/uploads/+server.ts` is GET-only — confirmed (correction to "route exists").
- `-threads 1` + 3600 s ceiling — confirmed `render-core.ts:305`, `native-dj-mix-render.ts:427,990`, `render-options.ts:18`.
- Intro/outro dead surface is `src/lib/dj-mix/contracts.ts:226,232` — corrected (not `compilation/contracts.ts`).
- Dirty tree is **11 modified + 10 untracked** — corrected.
- Sync is **rebase, not FF**, with 6 overlapping files — corrected.
- Media Studio already has the session-binding client (`showrunner-binding.ts`) — corrected.
- Renderer deletion has **13 source importers + 8 tests** and the desktop depends on `render-bridge.ts` — corrected; gated by M1b.

---

## 9. Next action
1. Operator confirms the 3 operator-owned decisions in §7 (or accepts the recommended defaults on the system decisions).
2. Execute M0 (re-snapshot untracked → commit → rebase → dispose clipsmith/showrunner).
3. Start M1 primitives + M2 curation page in parallel (disjoint files); run M4 feasibility gate before committing to exact-30:00.
4. Land this roadmap into `musicvideoshow-media-studio/docs/architecture/dj-sets-roadmap-2026-11-26.md` on the PR once validated.

---

## 10. Implementation status (2026-11-26, MARS-2)

Landed on `feat/media-studio-refactor-train` (one PR, no merge):

| Wave | Commit | Outcome |
| :-- | :-- | :-- |
| M6 | `eb97d165` | Split-sheet finalize exports: JSON + RFC-4180 CSV + Registry integer shares (second Hamilton pass, sums exactly 100), delivery package manifest v2 (v1/legacy replay unchanged), Showrunner delivery port wired with deterministic idempotency keys + artifact digest check + receipt lookup. **Refuses loudly (`showrunner_transfer_unconfigured` naming the missing env) until `SHOWRUNNER_BASE_URL` + `SHOWRUNNER_SERVICE_TOKEN` are provisioned.** |
| M3 | `ab461291` | The safety stub is gone: a pinned local ONNX vision model (transformers.js, q8, revision `1ceb3c7…`) classifies real extracted frames on this machine; worst frame wins; `clear` names `gore_not_modelled_locally`; hosted fallback only when the local model is UNAVAILABLE. Per-clip technical+safety records keyed by content digest; curation scan runs analysis after hashing and feeds the existing clear/needs_review/blocked badges + facet. Provisioning script + `docs/operations/SAFETY-ANALYSIS.md`. |
| M4 | `b7109752` | `planCompilationSet` splits a source longer than the target across comps (never trims; trim stays explicit). Verified on the 46-video collection: 8 comps, every comp 54,000 frames exact, the 50-min source split across 3 comps. Generated fill is the production path through a Comfy `/prompt`→`/history`→`/view` driver; loop fill only behind explicit `--allow-loop-fill`. |
| M5 | `183cbd72` | One `TimelineRulerHeader` behind `TimelineSurface`, the DJ Sets ruler and the Compilation ruler (three duplicates removed); finalize uses the shared `DeliveryPanel`; the nested Compilation in Clip Studio is gone; pre/post-roll is surfaced in the export summary. |
| M7 | `413c52a1` | Native renderer writes resumable container segments (`-f segment`, forced GOP), persists chunk state beside the artifact identity, resumes at the measured end of the last good segment, refuses gaps, and concat-copies into the delivery file. `-threads 1` is gone; the watchdog is 6 h; full exports chunk at `MEDIA_STUDIO_RENDER_CHUNK_SECONDS` (300) and proofs stay single-pass. |

Validation on the landed tree: `check` 0/0 · 176 unit files / 1,431 tests green · lint clean · design-token gate clean · `build` green · 8 rendered 30:00 drafts untouched.

### Remaining (not in this PR)

1. **M6 live leg** — blocked on the Showrunner service credential (`SHOWRUNNER_SERVICE_TOKEN`); the port refuses until then.
2. **M4 generated fill on real comps** — blocked on a running Comfy instance + an API workflow; the driver and refusals are tested.
3. **M3 gore** — local coverage is sexual content only; gore needs `MEDIA_STUDIO_SAFETY_ENDPOINT` (hosted) or a curator override.
4. **M1b desktop re-route** — required before deleting `render-bridge.ts` / `native-compilation-render.ts`.
5. **Exact-frame render proof at 30:00** — a full 1800 s export through the chunked path was not re-rendered here (the 8 existing drafts are the operator's evidence and were left untouched).
