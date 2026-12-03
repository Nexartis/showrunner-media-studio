---
name: dj-sets-workflow
description: >-
  Load when building, editing, rendering or delivering a DJ Sets / AI Music
  Video Show compilation — collecting the week's branded videos, analysing new
  content, naming a show, ordering clips (drag/swap, catalog→playlist), 30/60/90
  minute targets, interspersed newest-first bumpers, exact 30:00 renders,
  DID/creator review, split sheets, and Showrunner upload/encoding/submission.
  Runbook: `_WORKSPACE-DOCS/AI-MUSIC-VIDEO-SHOW/RUNBOOK-DJ-SETS-WORKFLOW.md`.
---

# dj-sets-workflow

The repeatable weekly show pipeline. Operator rules are hard lines; the runbook
carries the step-by-step commands and paths.

## Hard rules
- **Never cut a source video short.** If clips do not fit the target, move clips
  to another show (`compilation_over_target` / `compilation_clip_exceeds_target`).
- A show ends at **exactly** its target: 30, 60 or 90 minutes.
- **Bumpers are interspersed between videos**, taken **newest-first (mtime), then
  back catalog**; any remainder becomes a generated **AIMVS** bumper.
- **0.1 s pause** between videos; **0.5 s fade-out / 0.5 s fade-in** per video.
- The **title** is part of the show state and must flow to the render metadata,
  split sheet and upload.
- All new content is analysed (technical + safety) before it is used; blocked or
  unknown safety must be resolved.

## Procedure
1. **Collect** — drop new videos in the collection root; bumpers in `_Bumpers`.
2. **Analyse** — hit `GET /api/local/curation?limit=500` (probes/hashes/frames,
   writes `.media-studio/artifacts/analysis/<sha>.json`, cached thereafter).
3. **Curate + name** — editor `:8089/editor.html`: name the show, pick 30/60/90,
   drag catalog→any show, swap within a show, move across shows, Save (revisioned).
   Headless: `npx tsx scripts/dj-sets-set-title.mts --comp comp-01 --title "…"`.
4. **Build** — `npx tsx scripts/dj-sets-build-compilations-v2.mts --all` (or
   `--comp N`, `--plan-only`). Thread-woven order (`src/lib/dj-mix/threads.ts`),
   interspersed bumpers, exact target via `-t` + keyframe-dense tail.
5. **Review** — `index-v2.html` + pop-out player (current filter / any show).
6. **DID/creator review** — pull the content DID doc, show creator info, accept
   corrections; drift blocks the split sheet.
7. **Split + deliver** — `POST /api/local/dj-mix/split-sheet` (JSON/CSV + Registry
   integer shares, DID-gated); `POST/GET /api/local/dj-mix/deliver` (receipts;
   needs `SHOWRUNNER_SERVICE_TOKEN` + `SHOWRUNNER_BASE_URL`); finalize the split
   sheet in the Showrunner, upload for encoding, submit to the broadcaster.

## Key files
- Planner: `src/lib/dj-mix/compilation-fit.ts` (interspersed bumpers, exactness).
- Threads: `src/lib/dj-mix/threads.ts` (round-robin artist/label).
- Builder: `scripts/dj-sets-build-compilations-v2.mts`.
- State renderer: `scripts/dj-sets-render-state.mts` (title + 30/60/90 target).
- Editor: `scripts/dj-sets-editor.html` + `scripts/dj-sets-editor-server.mjs`.
- Catalog/state: `scripts/dj-sets-editor-init.mts` → `catalog-v2.json`, `state-v2.json`.
- DID: `src/lib/did/*`, `src/lib/server/showrunner-delivery/did-gate.ts`.
- Split/delivery: `src/lib/dj-mix/split-sheet-export.ts`,
  `src/lib/server/showrunner-delivery/*`, `src/routes/api/local/dj-mix/*`.

## Refusal signals
`compilation_over_target`, `compilation_clip_exceeds_target`,
`dj_sets_target_duration_mismatch`, `did_doc_missing`, `did_doc_sha_mismatch`,
`did_doc_split_mismatch`, `showrunner_transfer_unconfigured`,
`split_integer_total_unbalanced`.

## Verify
`pnpm run check` · `pnpm run lint` · `pnpm run test:unit`; Playwright for drag
swap/add, 30/60/90 red, player next/prev, metadata/DID drawer; `ffprobe` duration
== target; seek works (Range); CI green on the exact head.
