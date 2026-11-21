<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# DJ production pipeline audit — 21 November 2026

This report records the reviewed end-to-end system and measured source validation. Solunaria, Ardour and synth source slices below are committed and independently read back. The integrated AIMVS source combines the recorded-mix workflow with the existing desktop, compilation, branding and security work. Machine activation receipts and the attached MCP process identity are verified separately from source tests.

The workflow contract is [Recorded DJ mix workflow](../product/dj-mix-workflow.md), with operator guidance in the [AIMVS DJ mix skill](../../skills/aimvs-dj-mix/SKILL.md). The [repository README](../../README.md) defines runtime origins and provider configuration; [macOS distribution](../operations/macos-distribution.md) defines the installation and signing boundary.

## End-to-end system

| Stage | Durable identity and handoff | Reviewed boundary |
| --- | --- | --- |
| Aethr creation | Artist-scoped creation identity, original prompt/lyrics, observed model/settings, provider result and source hashes | Read-only connection check succeeded for the intended artist. New music generation and cloud mastering remain paused under the current collection policy; account configuration does not authorize spending. |
| Solunaria library | Canonical original source/version/hash and lossy-origin/recovery facts; separate selected master and version-bound feedback | Preserve original music provenance and exact master lineage. Unavailable original audio can retain historical metadata without becoming available media. Visual recipes are separate metadata, not rewritten music prompts. |
| Native Ardour/Ozone | Reviewed source condition/profile, private frozen native bundle and DSP state, exact decoded frames, independent output and intake receipts | Collection mastering uses native Ardour with Ozone 12 Advanced. Two native workers, one serialized intake and one observer are the qualified limit. A code/runtime change needs a newly reviewed freeze before another production run. |
| DJ USB | Reviewed volume identity, exact native PCM master hashes, playlist/library snapshots, verified backup, transaction and independent readback | Managed sync and a bounded update to an existing foreign library are distinct operations. Preserve unrelated records and live cues/grids. Completed plans are historical evidence, not commands to replay. |
| Finished recorder file | Completed recording bytes, checksum-verified local copy, probe results and explicit handling of recorder splits | Preserve the recording as the video master clock. Do not import an actively written file or assume one split is the complete set. Supported Solunaria mix imports are bounded to 8 GiB. |
| AIMVS production | Immutable audio custody; revision-fenced draft; reviewed cues/source context; compiled Story and generation digests; admitted candidate hashes; proof/full render identities and sidecars | Measured audio features guide listening review. Generation readiness, musical confirmation, rendered output and broadcast approval remain separate states. |

## Verified upstream state

| Component | Committed source | Verification in this audit |
| --- | --- | --- |
| Solunaria studio and tools | `0765ead83891f083350d1efe83003007d85e5488` | 203 isolated application tests passed with one optional tagging-environment skip; 23 API/availability/mix tests passed; 27 final focused revision/identity/projection tests passed; 80 native controller/intake fixture tests and seven waveform guards passed. All 32 frontend tests, frontend build, staged privacy/whitespace checks and fresh-checkout smoke passed. |
| Native Ardour source and documentation | `04eb236a8f9a9f1b23ffefa2782b790e8d340338` | 72 checks passed: 53 main tests, 17 MCP/client/security/dispatch tests and two renderer tests. Source/runtime/native-intake documentation was reconciled. |
| Squircle Drive plugin | Existing reviewed source, no new plugin commit in this pass | Host-free rebuild passed 374 DSP and 180 state checks. This does not establish acceptance in a live audio session. |
| Synth MCP completion | `dbed8fee41592479f30196f723169fec7a14a01c` | 16 tests passed. Six existing native auditions independently matched their requested four- or twelve-second frame counts, full PCM payloads and stored hashes. Live Ardour synchronization and musical pad acceptance remain pending. |

The canonical Solunaria app was started and selectively updated after checking that no jobs were active. All 12 logical SQLite tables remained exact, including 202 tracks, 157 feedback rows and 158 feedback events. The bounded library connector was checked against an exact selected master and a first page; a page is not the full catalog.

The broader historical Solunaria pipeline discovery is not claimed green. Its isolated run required generated/private catalog and beat fixtures plus the optional SciPy environment. Six waveform CLI guard failures found during that run were corrected; all seven dedicated guard tests then passed. Private fixtures were not copied into the source repository to manufacture a green result.

## Fixes and interface hardening

Solunaria now serves a bounded Studio catalog projection with exact version/hash/revision identity, full creative text and explicit pagination, omitting dense analysis and local media paths. Reusable visual recipes persist separately under the canonical track revision fence. Original prompts, lyrics and provenance remain intact.

Selecting a different audio version preserves earlier analysis/QC/phrase projections as history. Current QC and phrase data come from the selected version or are cleared when unavailable. Old source checks cannot relabel a new master. Ratings, listening decisions and arrangement reviews remain bound to their reviewed audio versions.

Recorded-mix discovery verifies SHA-256 before offering an existing-import shortcut; recorder filenames and file sizes can repeat across sets. Import independently hashes and verifies its local copy. Mix distribution mastering uses a separate FFmpeg candidate path with EBU R128 true-peak verification, bounded cumulative attenuation from a float intermediate and one final quantization/dither. The report retains measured peak and actual trim. Metadata/tracklist edits invalidate prior tagged exports, and export registration refuses when the metadata revision changed while tagging ran.

The historical waveform-refresh CLI now requires an explicit sealed source plan. It does not scan private repair history before honoring an explicit argument or automatically select a completed plan.

Ardour documentation now matches loopback binding, Host/Origin checks and exact-identity native editor control. Synth completion refuses truncated or wrong-duration PCM before accepting an audition or permitting feedback.

AIMVS integration work also tightens source custody, typed draft coexistence, revision conflicts, contained media/range reads and exact desktop process ownership. Desktop attachment checks bound health responses, reject redirects and unrelated services, and honor an explicit Studio origin. New recordings preserve their level by default; earlier explicit normalization choices remain intact. Render verification now checks soundtrack duration as well as container duration and refuses font or branding-asset changes during rendering. Stronger verification uses a new cache identity, so older insufficiently checked artifacts cannot be replayed as freshly verified.

## Native application and USB distinctions

The installed Ardour application remains an older local build: version 9.10-46, base `9f17c7e5a`. A separately preserved private rebuilt bundle is version 9.10-51, base `58aaa80ad`, with tracked-diff provenance. Neither is interchangeable with a production-qualified collection freeze. Native editor show/close/restart recall and a twelve-second zero-lag diagnostic export are bounded evidence; they do not qualify a new collection production run or establish musical acceptance. These local builds are not notarized distribution releases.

Private live native-master and History017 intake adapters are tied to frozen production evidence. They are intentionally absent from the portable source checkout. Selective activation preserved their live route registrations and did not migrate the library.

Historical USB delivery evidence covers **137 current native stereo PCM24 full-song masters**: 129 at 48 kHz and eight at 44.1 kHz. The verified library held 1,550 tracks, 183 playlist nodes and 6,571 entries. The separate vocal asset was excluded. Readback and safe ejection were recorded before this audit.

No DJ USB was mounted during the current local check. This is a historical verified handoff, not a fresh verification of an attached drive. Physical controller playback, sound/phrase acceptance and beat-grid approval remain pending; 24 appended songs have no reviewed grids/hot cues. This audit performed no USB writes, ejects, audio imports, new mastering, generation, scheduler changes, selection changes or approval changes.

## Recording-to-video procedure

1. Finish recording, retain the source, and inspect recorder splits for order, continuity, complete duration and native format. Establish one reviewed continuous input before claiming complete-set coverage.
2. Import the finished recording into a new AIMVS project. Read the actual MCP capabilities, tool inventory and immutable source SHA. Installing an updated runtime and refreshing a host connection are separate outcomes.
3. Measure waveform, energy bands and onsets. Detailed windows are bounded to 120 seconds at a 10 ms hop. Confirm cues and tempo anchors by listening; measurements do not establish song identity, beats, downbeats, lyrics or arrangement.
4. Link exact library track/version snapshots and preserve original music prompts/lyrics separately from visual recipes. Save reviewed source context and Story against the current draft revision.
5. Compile Story to validate context, confirmed cue locks, prompts and export-frame rounding. Read actual provider/workflow readiness, review the compiled request and authorize its quoted price or acknowledged unquoted compute before submission.
6. Reuse operation identities after ambiguous submissions and inspect durable project-owned jobs. Admit verified output before placement. Review first/last-frame conditioning or clean-frame relay as creative candidates; neither guarantees identity or motion continuity.
7. Place reviewed candidates against the current revision and frozen audio ranges. A short generated clip does not automatically fill a long passage; preserve neighboring source clocks and continuous coverage deliberately.
8. Render a bounded proof from the exact saved revision/digest. Verify actual picture, transitions, duration, frame rate, codecs, decoded audio alignment and provenance sidecars. Use a distinct effective render identity for the full film.
9. Verify the full deliverable, tracklist, branding, description, render plan and generation provenance. Unknown royalty allocations stay unresolved rather than invented. Rendering is not broadcast approval or registry publication.

The [workflow contract](../product/dj-mix-workflow.md) contains the exact current tools and recovery rules. [Platform architecture](../architecture/media-studio-2.0.md) defines the separate Registry/Showrunner boundary.

## AIMVS verification and operating limits

The patched framework is SvelteKit 3.1.1 with compatible Svelte, TypeScript and Cloudflare/Node adapters. Configuration and explicit private environment exports were migrated; undefined private values cannot erase supplied cloud bindings. The request-owned compatibility seam retains real database/service binding handles. See the [security advisory](https://github.com/advisories/GHSA-3r8g-jcqq-3p5j) and [official migration guide](https://svelte.dev/docs/kit/migrating-to-sveltekit-3).

The final core run passed **1,155 tests in 140 files**, including actual FFmpeg render regressions. The subsequent generated-launcher regression passed with all nine installer helper tests. Type checking reported zero errors/warnings, lint passed, and the design-token gate stayed at its unchanged baseline of 338 existing literals. Secret and license checks passed. Dependency auditing reported zero high/critical findings; 15 moderate and three low findings remain.

Worker tests passed 62 checks, desktop tests passed 38, and the isolated desktop/mobile browser suite passed 72 tests with two skips requiring a populated weekly operator fixture. The browser server had its own database/media roots and external-provider mutation fences. The DJ test covers saved-project loading, unsaved navigation cancellation and local recovery. No production project was edited by the browser tests.

Cloudflare build/dry-run and the three standalone Worker dry-run/startup checks passed. The self-contained adapter-node runtime was built and started from a separately assembled directory: both health and a SQLite-backed local draft route returned 200. Adapter-node 6 required an explicit noExternal matcher to keep JavaScript dependencies bundled while retaining the two native addons externally. A generated CLI execution test verifies LaunchServices environment forwarding and quoted paths/arguments. Actual macOS regressions reproduce metadata invalidating a signature, then verify the installer delegates its final local reseal to the canonical house signer before deep/strict verification and replacement. Failed signing preserves the previous app; this local ad-hoc mode makes no notarization or distribution claim. Two DJ fixture suites also passed with configured/PATH media binaries instead of Mac-specific paths.

A real stdio client verified all 64 MCP tools, capability-map parity and source-manifest integrity from an immutable source checkpoint with fresh frozen dependencies and a private database backup. MCP import, analysis, audio detail, continuity and rendering now honor the configured FFmpeg/FFprobe paths. The installed skill's machine runtime reference records the activated committed SHA; always compare it to the actual connected host capabilities before production. A previous host process does not become a new runtime merely because its configuration file changed.

Vitest exits successfully after a ten-second teardown notice reporting six open file handles. A diagnostic host-plugin exclusion did not resolve it and was reverted. This is recorded as a test-runner cleanup limitation, not a failed assertion or an invented root cause.

Production deployment remains blocked by the pre-existing shared dev/prod D1 database ID. Provisioning a separate production database is a distinct deployment decision. Live Showrunner transfer, Registry publication, physical-controller acceptance and a full-length creatively approved DJ film are not established by these local checks. The user's new recording remains outside audit fixtures and source maintenance.
