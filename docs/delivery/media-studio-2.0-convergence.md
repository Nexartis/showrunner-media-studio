# Media Studio 2.0 convergence contract

## Outcome

One AIMVS Media Studio creates bumpers and micro-dramas, applies reusable channel branding and attribution, measures the rendered master, records approval, and hands the immutable artifact to RIC. Operators no longer choose between a bumper app and a labeler app.

## Delivery increments

1. Canonical finishing profile, validation, snapshots, persistence, and approval invalidation.
2. Finishing workspace with logo/text overlays, safe-area preview, templates, timing, keyframes, typography, and filters.
3. Deterministic render adapter in the supervised quality sidecar, with native ffmpeg and explicit wasm capability selection.
4. Intake, batch queue, watched-folder adapter, captions, and append-only revision review. Native ffmpeg progress and ETA are now machine-readable, restart-safe in SQLite, and visible during fixture finishing.
5. Migration proof, dev deployment, end-to-end approval/RIC handoff, and donor retirement.

## Acceptance

- Reloads preserve the exact generation and finishing state.
- Any finishing change invalidates a prior spend/creative approval.
- Render plans are deterministic and reject missing capabilities instead of silently degrading.
- Preview geometry and rendered placement agree for landscape and vertical outputs.
- QC measures the post-finishing artifact; approval and RIC receipts bind its digest.
- Every donor capability is mapped to a tested destination before the donor repository is marked retired and archived.

## Implemented evidence

- The persisted v1 finishing profile now normalizes legacy drafts onto explicit delivery defaults without changing their canonical approval snapshot.
- The editor exposes one finishing workspace in both focused and production-console modes: platform safe-area guides, logo and text layers, timing, motion keyframes, output framing, filters, audio normalization, captions, and renderer capability status.
- `aimvs-media-render-plan/v1` compiles the profile into deterministic frame, overlay, audio, caption, encoder, metadata, and safe-area instructions. Unsupported browser/Wasm combinations refuse with named reasons; they are never silently reduced.
- Finishing state is part of draft persistence and the creative approval fingerprint, so any finishing edit revokes prior approval before generation.
- The local generation request now carries the normalized finishing profile in its immutable submission and digest. SQLite restores that exact snapshot after a sidecar restart, including legacy requests that predate finishing.
- The supervised quality path compiles that approved snapshot into a shell-free native ffmpeg invocation. The adapter carries the donor's pad/blur framing, filters, deterministic font and logo bindings, timing, fades, linearly interpolated keyframes, prepared ASS captions, two-pass loudness measurements, metadata, and software/VideoToolbox selection; missing runtime capabilities refuse by name.
- Fixture integration executes a non-default finishing plan, measures QC on the post-finishing dimensions, and binds both the canonical render plan and its SHA-256 digest into persisted provenance before review or RIC handoff.
- Automatic captions now use the donor-proven whisper.cpp protocol to extract 16 kHz mono audio, normalize strict SRT, generate deterministic karaoke ASS, ship a configured font into libass, and bind model/font/SRT/ASS digests into provenance. Missing model, font, whisper binary, or ASS filter refuses by name; nothing silently drops captions.
