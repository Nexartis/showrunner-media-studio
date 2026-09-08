# Media Studio 2.0 convergence contract

## Outcome

One AIMVS Media Studio creates bumpers and micro-dramas, applies reusable channel branding and attribution, measures the rendered master, records approval, and hands the immutable artifact to RIC. Operators no longer choose between a bumper app and a labeler app.

## Delivery increments

1. Canonical finishing profile, validation, snapshots, persistence, and approval invalidation.
2. Finishing workspace with logo/text overlays, safe-area preview, templates, timing, keyframes, typography, and filters.
3. Deterministic render adapter in the supervised quality sidecar, with native ffmpeg and explicit wasm capability selection.
4. Intake, batch queue, progress, watched-folder adapter, captions, and append-only revision review.
5. Migration proof, dev deployment, end-to-end approval/RIC handoff, and donor retirement.

## Acceptance

- Reloads preserve the exact generation and finishing state.
- Any finishing change invalidates a prior spend/creative approval.
- Render plans are deterministic and reject missing capabilities instead of silently degrading.
- Preview geometry and rendered placement agree for landscape and vertical outputs.
- QC measures the post-finishing artifact; approval and RIC receipts bind its digest.
- Every donor capability is mapped to a tested destination before the donor repository is marked retired and archived.
