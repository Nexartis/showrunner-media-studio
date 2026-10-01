# Media Studio 2.0 convergence contract

## Outcome

One AIMVS Media Studio creates bumpers and micro-dramas, applies reusable channel branding and attribution, measures the rendered master, records approval, and hands the immutable artifact to RIC. Operators no longer choose between a bumper app and a labeler app.

## Delivery increments

1. Canonical finishing profile, validation, snapshots, persistence, and approval invalidation.
2. Finishing workspace with logo/text overlays, safe-area preview, templates, timing, keyframes, typography, and filters.
3. Deterministic native-ffmpeg render adapter in the supervised quality sidecar. Browser/Wasm rendering remains an evaluated future adapter, not an installed RC runtime.
4. Intake, batch queue, watched-folder adapter, captions, and append-only revision review. Native ffmpeg progress and ETA are now machine-readable, restart-safe in SQLite, and visible during fixture finishing.
5. Migration proof, dev deployment, end-to-end approval/RIC handoff, and donor retirement.
6. MCP production composition: rooted source admission, deterministic multi-video rendering, segment labels, per-boundary transitions, restart-safe plan binding, and explicit Showrunner handoff seams.

## Acceptance

- Reloads preserve the exact generation and finishing state.
- Any finishing change invalidates a prior spend/creative approval.
- Render plans are deterministic and reject missing capabilities instead of silently degrading.
- Preview geometry and rendered placement agree for landscape and vertical outputs.
- QC measures the post-finishing artifact; approval and RIC receipts bind its digest.
- Every donor capability is mapped to a tested destination before the donor repository is marked retired and archived.
- The Operator controls segment order, titles/bylines, and each transition; the MCP never silently substitutes a creative decision.
- A compilation cannot report completion until a non-empty artifact exists and its SHA-256 digest is returned.
- Reusing a compilation identity with changed creative input refuses across MCP restarts.

## Implemented evidence

- The persisted v1 finishing profile now normalizes legacy drafts onto explicit delivery defaults without changing their canonical approval snapshot.
- The editor exposes one finishing workspace in both focused and production-console modes: platform safe-area guides, reusable show presets, logo and text layers, structured attribution panels, absolute and end-relative timing, keyframe creation, output framing, filters, audio normalization, caption quality selection, and the honest native-sidecar RC boundary. Donor drag geometry and editable fades are operator-authored on the finishing preview. Full typography is not claimed parity: per-line styles and text case remain unmigrated. Workflow management remains an explicit migration row.
- `aimvs-media-render-plan/v1` compiles the profile into deterministic frame, overlay, audio, caption, encoder, metadata, and safe-area instructions. The RC installs only the supervised native adapter; the uninstalled browser/Wasm evaluator continues to refuse unsupported combinations by name and is not presented as an available renderer.
- Finishing state is part of draft persistence and the creative approval fingerprint, so any finishing edit revokes prior approval before generation.
- The local generation request now carries the normalized finishing profile in its immutable submission and digest. SQLite restores that exact snapshot after a sidecar restart, including legacy requests that predate finishing.
- The supervised quality path compiles that approved snapshot into a shell-free native ffmpeg invocation. The adapter carries the donor's pad/blur framing, filters, deterministic font and logo bindings, timing, fades, linearly interpolated keyframes, prepared ASS captions, two-pass loudness measurements, metadata, and software/VideoToolbox selection; missing runtime capabilities refuse by name.
- Fixture integration executes a non-default finishing plan, measures QC on the post-finishing dimensions, and binds both the canonical render plan and its SHA-256 digest into persisted provenance before review or RIC handoff.
- Automatic captions now use the donor-proven whisper.cpp protocol to extract 16 kHz mono audio, normalize strict SRT, generate deterministic karaoke ASS, ship a configured font into libass, and bind model/font/SRT/ASS digests into provenance. Base and small quality choices resolve to separate configured model files (with the original single-path setting retained only as a legacy base-model alias). Missing selected model, font, whisper binary, or ASS filter refuses by name; nothing silently drops captions.
- Native text overlays and captions default to the Inter 400/700 caption face under the SIL Open Font License. The 12 catalog families are digest-pinned style files. The local host verifies pinned file digests before startup, passes the same catalog to FFmpeg `drawtext`, and refuses a missing or drifted face instead of falling back to a machine font.
- Local batch intake accepts 1–100 fixture jobs, binds source provenance and revision lineage into each immutable submission, derives deterministic job IDs from source idempotency keys, and returns a replay-safe batch receipt. A reused key with different creative bytes is refused before any job is created.
- Local source intake accepts only authenticated loopback requests and only files beneath explicit `MEDIA_STUDIO_SOURCE_ROOTS_JSON` roots. It rejects symlinks, non-files, empty/oversize media, unsupported containers/codecs, and files that change during custody. The exact bytes are streamed into a SHA-256-addressed, read-only managed object before the immutable job and raw-artifact row are created; no external path is persisted in provenance.
- The optional `MEDIA_STUDIO_WATCH_BINDING_JSON` sidecar binding observes one top-level folder, waits for size and modification time to remain stable across scans, and now custodies and transforms the actual stable video rather than synthesizing an unrelated fixture. It ignores hidden, nested, non-video, and zero-byte entries; it never moves, renames, or deletes source files.
- Remote source custody now accepts bounded byte streams, verifies declared length and SHA-256 before content-addressed promotion, probes the immutable media, and removes every refused partial. Live Showrunner sync is intentionally held: its current routes require an interactive user session and RIC-bound user token, so Media Studio does not expose a static-token bypass. Activation requires one validated, short-lived service principal accepted by Sentinel, the exact-site Showrunner scope, and RIC.
- The local review queue projects every durable candidate and its append-only history, filters the latest intake batch or decision state, compares the custodied source with the finished delivery, and records Needs work, Use source, Deferred, or exact-digest approval decisions without overwriting prior evidence.
- The finishing workspace now carries the donor's four AIMVS show presets (bumper, music video, short/episodic, and film), editable structured attribution, clean/black-panel/lower-edge treatments, and end-relative timing. Presets copy into each durable project profile, resolve against the actual source duration at render time, and use the project's rights-cleared logo asset when one is available.
- A watched-folder binding names `id`, absolute `path`, `projectId`, `promptTemplate` (including `{filename}`), `briefRevision`, 8–30 second `durationSeconds`, `submittedBy`, and `authorityDecisionId`; `pollIntervalMs` is optional. That local-only binding is the explicit supervised delegation recorded on every admitted fixture job.
- Watched-folder intake is opt-in and supervised by the existing local sidecar lifecycle. Invalid bindings fail loudly at startup, while per-cycle failures are classified and retried without marking source files handled.
- Candidate feedback is an immutable, digest-bound event stream with donor-compatible `needs-work`, `use-source`, and `deferred` decisions. Needs-work feedback requires actionable notes; optional reason codes and timecodes survive restart, and idempotency keys make network replay safe.
- Reprocessing requires a Needs-work event, the same project, the next brief revision, and changed creative bytes. The successor job ID is deterministic, the original intake provenance is preserved, and explicit lineage binds the parent job and feedback event. Source-backed revisions reuse the exact verified content-addressed raw object and source digest; they never re-read the mutable inbox path or synthesize replacement footage.
- SQLite migration 8 permits immutable MP4 and QuickTime raw custody while keeping delivery masters MP4. Project export/import preserves each artifact's media type and byte digest.
- The MCP server now binds the native compilation port whenever absolute source roots are configured. It renders real video and audio with atomic artifact promotion, content digest evidence, operator-authored lower labels, and per-boundary `circleopen`, `smoothleft`, `fade`, `fadeblack`, `wipeleft`, `slideleft`, or `pixelize` transitions. Integration tests execute FFmpeg, replay the exact artifact, and refuse an idempotency identity rebound.
- The cross-product MCP contract is authority-preserving: Showrunner owns assignment/download and playlist/broadcaster records; Media Studio owns branding, creative composition, finishing, QC, and approval; RIC/Registry owns immutable media identity. Live review/receipt publication remains locked until Sentinel/RIC service-principal authority is bound, and no interactive-session or static-token bypass is accepted.
