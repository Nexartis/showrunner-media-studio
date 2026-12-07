# Solunaria production pipeline review

Developer handoff for the next video DJ set. This directory preserves source prototypes, executable workflow recipes, tests embedded in their original diffs, and the decisions needed to migrate them. It is a review archive. Application entry points do not load it.

## Start here

| Material | What to review |
| --- | --- |
| `patches/media-studio-layer-review-and-mastering.patch` | Primary rescue. This 19-file diff starts at saved-assembly commit `163a5756` and includes layered review `d54d6a39`, timeline-aware mastering `56040aac`, and literal SHA handling `0707b0f0`. It includes desktop panels, routes, MCP tools, Comfy adapters and tests. Read the diff before applying it because the current app has changed. |
| `workflows/finishing/` | Actual finishing scripts for changed-window review, LTX generation admission and conformity, sliding-window RIFE/SeedVR2 repair, color and voice, contextual effects, and assembly and QC. `sliding-master/Comfy-RIFE-Exact-Repair.api.json` is the reusable Comfy API graph. |
| `workflows/experiments/` | Earlier source for animatics, motion, transition QA, the audio-story pipeline, clip lineage and the proof runtimes. Some scripts assume the historic checkout layout or call an installed sidecar. Keep them as implementation evidence. |
| Other patches | Historical source-only checkpoint deltas for the broadcast editor, REC004 publishing and artwork, Solunaria listening and collection review, Ardour/Ozone probes, and sailboat work. These may overlap with current code. Review by capability before porting any hunk. |
| `runbooks/dj-sets-workflow.md` | Source copy of the local DJ Sets workflow skill, retained for comparison with the current broadcast runbook. |

The Python and JavaScript recipes use relative project layouts, configured media roots and documented tool paths. Assign the placeholder paths for the review machine in the historical scripts that still have them. The original media files, job output, live databases, credentials and machine runtime are outside this handoff. Filenames and fixed frame counts in older recipes document their input contract. Generate new synthetic fixtures for verification.

## Pushed dependencies

- [Solunaria PR #1](https://github.com/tony-nexartis/dj-squircle-solunaria/pull/1) at `a73d54571cddf185d2b91126529a08bde593b3ef` owns the tested Aethr Python client, quote, approval, generation, polling and exact output intake. Start with `pipeline/aethr_client.py`, `pipeline/study_generate.py`, `pipeline/download_aethr_outputs.py`, and `pipeline/study_ingest.py`.
- The same branch owns `local-solunaria-studio/backend/exporting.py`, `pipeline/keeper_usb.py`, the vendored Rekordbox writer and independent parser. Use `local-solunaria-studio/tests/test_usb_sync.py` and `pipeline/test_keeper_usb_safety.py` to retain byte-exact selected masters, PDB and sidecar checks, transaction recovery, volume identity and readback.
- [DJ Squircle Studio](https://github.com/Nexartis/dj-squircle-studio/tree/a54df03a947735987972d8aff85179bed304148d) contains the new desktop app. Its Aethr integration exposes status and quotes. Treat paid generation, recovery, source intake and USB as migration work.
- [Media Studio PR #44](https://github.com/Nexartis/musicvideoshow-media-studio/pull/44) already carries frame-bound transition review, Comfy/LTX and saved-draft encoded assembly. [Ardour](https://github.com/tony-nexartis/dj-squircle-ardour/pull/1), [Drive](https://github.com/tony-nexartis/dj-squircle-plugins/pull/1) and [Synth](https://github.com/tony-nexartis/dj-squircle-synth/pull/1) have their own change history.

## Next iteration

| Order | Integration | Acceptance check |
| --- | --- | --- |
| 1 | Rebase the layered review and mastering behavior onto the current timeline, generation and media-engine interfaces. Keep one frame clock, one saved revision and one local control plane per app. Model cut anchors, beat and phrase evidence, previous render digest, changed intervals, approved treatment and artifact provenance. Desktop, MCP and OAEI should call the same typed commands. | On two saved revisions, show changed windows with context and verify review layers in parallel. Reject stale revisions, changed source hashes and overlapping admissions. Confirm unchanged windows remain unchanged in the plan. |
| 2 | Move the Aethr job lifecycle behind the generation port in DJ Squircle Studio. Resolve the pinned client explicitly. Persist artist identity, quote, approved spend, job ID and exact output before processing. Reconcile uncertain submission with the recorded job. Intake each take with prompt, requested vs measured settings and source hash. | Run mocked quote → approval → submit → resume → download → intake including a restart and an ambiguous response. An authorized live canary must read back the output, then import it once without a second charge. |
| 3 | Adapt Solunaria's USB planner and writer behind the DJ app's mastering and export surface. Keep preview, plan binding, apply and independent readback. Bind the exact selected master, target volume and expected PDB state. Persist rollback data and generation provenance. | Re-run mock-volume tests against a same-name wrong device, stale plan, interrupted write and successful retry. Confirm byte-identical supported PCM WAVs and perform one RX3 check before routing regular exports through the new app. |
| 4 | Port the finishing recipes in order of authority. Preserve authored cuts and the audio clock. Use RIFE for exact missing frames, SeedVR2 for admitted restoration and first/last-frame LTX for contextual bridges. Keep speech and environment on separate stems. Deduplicate variant encoders and scripts into the shared ports after parity is demonstrated. | Generate a synthetic test reel on a fresh machine. Put a repair at a window boundary and protect an authored cut and a title. Verify each output frame has one owner, the exact clock and chapter timing survive, measured audio meets the selected delivery profile, and changed windows match approved treatments. |
| 5 | Run one recorded-set rehearsal through the installed desktop and attached MCP. Keep local finishing and Registry submission, HLS package readiness, playlist approval and schedule readback as distinct states. | Verify the release chain on the exact asset and record the desktop and MCP revision. Archive historical copies only after the replacement is verified. |

Review owners should first agree on these port boundaries. Keep this source archive available through the rehearsal so each accepted feature can be traced back to the implementation and fixtures used to evaluate it.
