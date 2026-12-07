# Recorded DJ mix workflow

The DJ mix station turns one completed continuous recording into a reviewed video
and delivery sidecars. The recording is the master clock. The Studio owns local
custody, saved drafts, measured audio features, Story compilation, generation
requests, candidate placement, rendering and provenance. Music creation, Ardour
mastering and DJ USB management remain separate upstream operations.

## Source and runtime

Open the DJ mix station at the running local app origin with
`?station=dj-mix`. Check `media_capabilities_get` and the actual tool inventory
before using MCP. The returned `sourceSha` identifies the immutable server
source; installing a successor and refreshing the host connection are separate
steps. A dirty checkout cannot be presented as an exact clean commit.

Configure a process-bound tenant and explicit absolute intake roots using
`MEDIA_STUDIO_TENANT_REF` and `MEDIA_STUDIO_SOURCE_ROOTS_JSON`. Keep existing
media and provider settings in their managed locations. Missing roots, render
ports, provider configuration or workflow requirements remain explicit failures.
Credentials belong in protected server settings, never drafts or browser code.

Import a finished recording with `media_dj_mix_audio_import`. Import creates a
new project and hashes/probes the source. Draft edits cannot replace that audio
custody. New imports and drafts without a normalization choice default to
`audio.normalize: false`. The renderer applies loudness processing only for an
explicit `true`; it retains an earlier saved `true` choice rather than changing
an existing revision. Review that choice on older projects. Original recording
bytes and native sample rate remain preserved in custody; the MP4 soundtrack is
a separate 48 kHz stereo AAC delivery encode. Copying an actively written recorder
file is not a verified complete recording.

## Operator and MCP sequence

1. Read the saved draft and exact revision. Import approved seed images/videos
   into the media bin. Link actual library track/version records with
   `media_library_list`; a metadata link does not identify a song in the mix.
2. Retain original music prompts, lyrics and generation provenance separately
   from visual recipes. Pin the version/hash, source revision and snapshot
   digest. The played Ozone master and its original generation source can have
   different hashes. Historical metadata can be available while its original
   audio is unavailable; keep that warning.
3. Measure the recording with `media_dj_mix_audio_analyze`, or request a bounded
   window of at most 120 seconds with `media_dj_mix_audio_detail`. Detailed
   windows have a 10 ms analysis hop. Waveform, energy bands and onsets support
   listening review; they do not establish beats, downbeats, lyrics or sections.
4. Confirm musical cues/tempo anchors against the recording. Save the Story
   plan and source-bound track context using the current draft schema and
   `expectedRevision`. Candidate annotations stay outside confirmed snapping.
   Arrangement reviews apply only to their bound audio version.
5. Call `media_dj_mix_story_compile` for immediate text/frame validation. Inspect
   each beat's readiness, prompt, cue locks and export-frame rounding. A ready
   beat does not establish full-recording coverage.
6. Read `media_dj_mix_comfy_capabilities`. Compile the exact saved revision,
   registered workflow/settings, admitted seed and Story digest with
   `media_dj_mix_comfy_compile`. Endpoint bridges require a workflow that
   supports an admitted ending seed. Review the compiled digest before compute.
7. Submit an authorized request with a stable operation ID and explicit
   acknowledgement of unquoted compute cost. Inspect project-owned jobs after
   reconnect or an uncertain response; reuse the operation identity instead of
   submitting a duplicate. Provider configuration or subscriptions alone do not
   establish spending authority or zero cost.
8. Review the completed locally admitted candidate. For continuation,
   `media_dj_mix_continuity_extract` decodes a clean source frame and binds the
   parent hash/frame/PTS. Inspect it before using it as the next seed.
9. Place reviewed Story candidates with `media_dj_mix_story_place` against the
   current revision. Placement verifies frozen script, context, source and range,
   splices only that range and preserves retained source clocks. It uses a clip
   once; a short clip does not automatically fill a long passage.
10. Re-read the draft, then render using its exact `expectedRevision` and
    `expectedSha256`. Use a bounded proof before the full film. Proof and full
    requests have distinct effective render identities.

The quoted image-to-video bridge is a separate generation route. Read
`media_dj_mix_generation_capabilities`, request the exact shot quote, review the
amount/settings, then submit the approved quote with the same operation ID.
Its provider availability is independent from Comfy readiness.

## Long-form motion and review

### Picture joins and editorial intent

Open **Production → Transitions** to inspect frame-quantized planned picture
joins. Picking a join seeks the preview to that frame. The panel shows the
dominant picture before and after, the scheduled transition window, and the
nearest confirmed beat, bar and phrase when a reviewed recording grid covers it.
A planned join is review evidence. Inspect the finished pixels and soundtrack
before accepting it.

For agent review, call `media_dj_mix_production_context` with the exact saved
revision and digest, `includeTransitionReview: true`, and follow
`transitionReview.nextOffset` with `transitionOffset` and `transitionLimit`.
Use the picture custody digests and provenance references to retrieve exact
generation prompts. Keep that provenance separate from chapter music prompts,
intended story direction and observed picture.

The local typed draft endpoint accepts up to 2 MiB of JSON. Keep measured
waveforms, bulk beat candidates, encoded comparisons, and complete prompt
receipts in their referenced artifacts. The draft carries the editorial
decisions, clocks and source bindings used to reproduce the review.

Record why an abrupt cut is deliberate. Save the chosen technique and its story
and musical rationale as a transition decision. A candidate decision calls for
review. A confirmed decision documents an editor's choice. A changed source or
placement invalidates that binding and makes the decision available for rebinding.
Generic transition notes remain available for observations without a picture join.

Check both actual source handles before scheduling an overlap. A fade or optical
treatment confined to one side cannot mix the outgoing and incoming pictures.
For an off-timeline compositor, preserve the exact programme frame count, title
and cue placement, and soundtrack by using admitted handles around the boundary.
Review bounded before/after exports and record the used source intervals, overlap
duration, target frame and proof hash. Keep candidate beat/phrase estimates
distinct from confirmed timing. If the audio was repaired or already assembled
with preroll, bind its exact digest and map clocks before comparing frames.

Freeze the chosen programme audio and its relation to original recording time,
repair edits and preroll/postroll. Keep programme frame ranges, source in/out
frames and audio sample ranges explicit. A native 24 fps candidate and a 30 fps
programme have different frame indexes even when playback speed is unchanged.
Select the clean relay seed from the last frame actually used by the edit.
When a useful prefix is shorter than the generated output, retain the complete
source and bound its approval to the selected range. Inspect that interval
before allowing the next candidate to use its seed.

Use a source coverage ledger while building a long film. Each main-picture range
names its selected video, source hash, source offset and intended action. Preserve
unfilled ranges visibly in the draft and refuse a claimed continuous-motion
export until the requested range is covered. Credits can hold over restrained
motion when the brief calls for it. Source generation, source coverage, finishing
and the actual encoded movie each need their own evidence.

Review all scene entrances as compositions, then inspect first, middle, last and
suspect frames in the delivered interval. Distinct hashes can still depict the
same scene. Perceptual similarity and motion measurements help choose where to
look, while actual images determine whether a scene advances the story and
preserves the intended performer. Check hands, instruments, clothing, accessories,
frame edges and model-invented overlays at sufficient size. Small changes in
an interface or a quiet coast can require localized motion inspection.

Keep one owner for each generation interval and use stable provider identities.
Parallel workers need atomic unique temporary files and a shared update lock or
equivalent serialized ledger transaction. Rendering the same immutable scene
from two callers also needs one output owner. Separate queue latency, execution
latency and review wait so concurrency decisions use the measured bottleneck.
Account exhaustion or an explicit provider refusal requires reconciliation and
a new authorized route decision. Accepted output and its provenance survive a
later provider failure.

When repeated long continuations change a performer or dissolve an instrument,
reduce the next request to a supported short native duration or make a new
motivated camera cut. A repair prompt should express one physical action and
the actual last clean view. Check that generic scene directions do not append a
conflicting reveal or performer instruction. Keep rejected outputs and their
children excluded. A new source, a display crop and an editorial cut preserve
different histories, so record the actual operation and exact selected hash.

Apply long title holds as explicit programme ranges with consistent fades.
Inspect the encoded title after its prior expiry as well as near its entrance.
Place reactive camera/light treatment beneath typography and bind it to measured
audio evidence. Review diffusion or optical bridges on both sides of the actual
cut. Preserve the musical clock while verifying that the selected treatment
keeps the action moving.

For a full release, freeze the exact source timeline before scene rendering and
audit that same snapshot. Check complete source decode, repeated source ranges,
possible still holds and resets, then decode the complete encoded movie. Inspect
representative joins, sustained instrument actions, character exits, title holds
and opening/closing sequences. Compare decoded audio against the frozen
programme across the film. A native project containing the correct sources can
still have finishing steps implemented outside its current renderer. Describe
those steps honestly and retain their render plan and verification receipts.

## SDR export color and chapter authority

The native renderer composites SDR sources and graphics in its BT.709 working
space. Prepare HDR and wide-gamut sources as reviewed SDR assets before placing
them. At delivery, the renderer converts the final picture samples to limited
range and writes BT.709 matrix, primaries and transfer metadata into both H.264
and its MP4 container. Output readback verifies those fields with the raster,
duration and 48 kHz stereo soundtrack.

The compiled programme owns chapter titles and intervals. Native exports map
only their generated chapter metadata. A programme with chapters disabled emits
a chapterless film even when an admitted source contains chapters or a title.
The delivery profile participates in the native render identity, so an earlier
export keeps its existing custody while a request using this profile produces a
new verified artifact. Verified encoded-assembly replay retains its exact
approved encoded video and uses its separate assembly verification contract.

## Continuity, delivery and recovery

First-image conditioning carries a still and narrative prompt. Registered
first/last-frame conditioning supplies two endpoints; it does not guarantee
pixel-exact endpoints, identity or motion continuity. Clean-frame relay carries
one decoded still rather than a multi-frame latent history. Prompt travel is
workflow-specific: current LTX adapters reject unsupported timed schedules.
Long diffusion passages require reviewed continuations and editorial assembly.

Generated media and extracted frames carry output-bound provenance references.
Preserve references when retaining their source; clear them when replacing it.
`media_dj_mix_provenance_get` verifies immutable records and admitted output
bytes. Legacy media without recorded provenance remains usable legacy media.

Exports retain `render-plan.json`, `generation-provenance.json`, the split sheet,
branding, tracklist and YouTube description. Portable provenance preserves music
context and hashes while redacting private paths and secrets. The renderer
checks referenced provenance before fresh render or cache reuse. Audio, visual,
font and station-bug inputs are hash checked before and after fresh rendering;
changed resources refuse promotion. Output checks include both the container
clock and the audio stream duration, so a film cannot pass merely because its
picture continues after the soundtrack ends. Render identities include the
verification generation to exclude older, less strictly checked cache entries.
Declared royalty shares are required; missing shares are never inferred.

MCP audio failures preserve the audio service's classification, including
`audio_analysis_source_hash_mismatch`, `audio_detail_source_hash_mismatch` and
invalid/integrity cache errors. Investigate changed source bytes or evidence
before retrying. Re-importing, rewriting evidence or silently choosing another
recording is not recovery of the original identity.

Verify the actual output's duration, dimensions, frame rate, codecs, complete
decode, source clocks and representative opening/joins/loud/closing passages.
Compare decoded soundtrack alignment against the recording. Technical checks,
creative listening/viewing acceptance and broadcast approval are distinct.
Registry publication remains refused until its real roundtrip is bound.

## Verification and current limits

The 20 November 2026 REC003 continuity exercise produced two real LTX-2.5
first/last-frame candidates and a 10-second 1080p export. Its corrected proof
passed complete decode and five audio windows with zero measured sample lag;
a hard-cut frame-loss defect and preview handoff race were fixed during that
exercise. That exercise demonstrates a bounded pipeline proof.

The 21 November REC004 Solunaria production completed a 116,915-frame film at
30 fps, 1920×1080 and 3,897.166667 seconds using 419 distinct video sources
across 93 scenes. All 25 track credits held for 600 programme frames. Its
immutable render packet recorded complete decoding, 74 decoded audio
comparisons, title-picture checks at 2 and 17 seconds into every hold and
116,886 sliding one-second motion windows. The native source timeline was
independently saved and read back at revision 18. Detailed reactive finishing
used a private scene renderer and its own receipts. This proves the recorded
production and its source import; inspect current capabilities before assuming
that every finishing step is exposed by the next installed runtime.

A 21 November 2026 read-only host probe returned source
`82c3bca8053e493b9373a12ad430a35e5f1b2909`, 48 tools and the Story,
continuity, provenance and audio-detail interfaces. Comfy's configured cloud
runtime was reachable and all three registered workflows passed node/model
preflight. The general image-to-video bridge reported configured execution
without an execution proof. Read current capabilities rather than reusing this
snapshot as readiness authority.

The integrated source exposes 67 tools. The DJ mix interfaces include narration
import, a revision-fenced production context reader and editorial still motion.
The inventory also includes compilation review and finalization, branding, health
and durable outbox controls.
An in-memory MCP inventory regression verifies exact agreement with the
capability map. This source inventory does not mean an already-running 48-tool
host process has installed the successor; verify its source SHA separately.

Optional [production layers](dj-mix-production.md) add ordered picture and audio
tracks, explicit music ducking, text credits, source-bound bilingual lyric pairs
and recording/program clocks around the continuous mix. Existing drafts remain
compatible. Fit full mix restores the whole recording, including its quiet tail.
The master recording has its own waveform lane. Expanded audio detail shares the
layer timeline's time window; windows over 120 seconds use the measured overview.
Optional Follow playback pages the view during playback without seeking; manual
panning suspends it. Vertical resize handles and Reset panel sizes adapt the panels to
reviewing sound, picture or layers. Layout preferences are local, not draft edits.
External saved revisions are surfaced before a stale editor can overwrite them.

The Context tab stores characters, visual style, recurring motifs, chapter
intentions and an explicit generation route. Read the same saved material through
`media_dj_mix_production_context` with `expectedRevision` and `expectedSha256`.
Candidate lyrics and design direction remain distinguishable from confirmed
material. Aethr account access is checked through its connected tools or the
configured Solunaria bridge; AIMVS fal and Comfy availability do not prove Aethr
account access or an approved generation. See the production contract for limits.

Automatic song recognition, confirmed beat/downbeat/phrase detection, lyric
alignment, stem separation and native multi-frame temporal extension are not
built into the application. Separate local analysis can supply review candidates.
Exact musical timing, long-form creative continuity and the full output remain
review work. During a live DJ recording, audit with read-only probes and isolated
fixtures; defer audio-device changes, playback, USB mutation and production
generation until their intended production step.

Relevant implementation checks include `mcp-dj-mix*.test.ts`,
`dj-mix-story.test.ts`, `dj-mix-continuity.test.ts`,
`dj-mix-provenance.test.ts` and the real FFmpeg render regressions. Tests use
isolated fixtures; they do not approve source music or new provider spend.

The isolated DJ browser regression opens a saved recording, changes its title,
declines station navigation and verifies both retained edits and local recovery.
It exposed a nonreactive mount flag that prevented recovery persistence; the
mount flag is now reactive. All DJ API calls in this test are intercepted and
mutation attempts refuse, so the operator library is untouched.

## Local editorial still motion

Use `/dj-mix-motion`, `POST /api/local/dj-mix/still-motion`, or
`media_dj_mix_still_motion_create` to turn an admitted still into a silent local
camera move. Choose exact frames, 24/25/30 fps, an even raster up to 1920×1080,
movement settings and source attribution. The operation verifies complete frame
count and source/output hashes, uses a stable operation ID, and records an
immutable `editorial-motion` lineage. It uses local FFmpeg compute without a
provider charge. Importing the candidate into the media bin preserves its full
length for reviewed placement and export. Its movement describes editorial
interpolation across the source still.
