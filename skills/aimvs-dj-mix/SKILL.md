---
name: aimvs-dj-mix
description: Operate recorded DJ mix videos in AIMVS Media Studio through MCP or its editor, with reviewed musical timing, source context, continuity, provenance and verified exports.
---

<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# AIMVS DJ mix

Read the [current workflow contract](../../docs/product/dj-mix-workflow.md) for
operator/MCP sequencing, recovery and technical limits. Start from the user's
actual project and running editor origin with `?station=dj-mix`; a remembered
local port or tool count is not runtime authority.

## DJ Sets broadcast wheels

When the task names the standalone DJ Sets editor or broadcast wheels, use the
[weekly broadcast runbook](../../docs/operations/weekly-broadcast-runbook.md).
Inspect the saved order, programming audit, and last-render evidence separately.
Operator selections and removals control the lineup and its length. Derive the
runtime from whole selected cues, actual bookends, and pauses. Legacy
`targetMinutes` is optional metadata. Never add footage to meet that old target.
Never blend promos, append a fragment of another spot, or reuse footage across
the lineup. One cue is one standalone source. Audition and document every
generated spot and any approved single-source interval. Verify the derived clock,
a clean audit, and Operator direction before writing or rendering. Use the
standalone DJ Sets MCP described in the runbook for these files.

## Establish the recording and source context

- Read `media_capabilities_get` and list saved drafts before editing. Verify the
  actual tool inventory and returned source SHA. Installing a runtime and
  refreshing the host connection are separate outcomes. A stale schema must
  not save a draft carrying fields that it does not understand.
- Import a completed continuous recording as a new project. The recording hash
  and clock remain authoritative; draft editing does not replace audio custody.
  Preserve recorded levels unless the user chooses normalization. During live
  recording, use read-only probes and isolated fixtures while preserving active
  audio devices, playback and USB state.
- Bind actual library track/version metadata with `media_library_list`. Keep
  original music prompts, lyrics, generation provenance and arrangement review
  separate from reusable visual recipes. Preserve source revision, audio version
  and snapshot digests. The played master and its original generation can have
  different hashes. Historical metadata with unavailable audio does not admit
  those missing bytes or authorize a substitute.
- Read measured waveform, energy and onsets for listening review. A detailed
  audio window is bounded to 120 seconds with a 10 ms analysis hop. Measurements
  do not establish song identity, beat/downbeat, lyrics, instruments or sections.
  Confirm manual cues/tempo anchors against the recording; candidate annotations
  do not become snap targets or verified arrangement reviews.

## Plan and generate

- Follow the user's creative brief and selected references. Preserve intentional
  diffusion morphing and recognizable subjects when requested. Keep proposed
  story/timing distinct from reviewed musical structure; never invent lyrics,
  source identities or confirmed cues to remove a readiness issue.
- Save explicit scene/Story edits against `expectedRevision`. Preserve neighboring
  boundaries and continuous coverage when rearranging regions. Keep dirty edits
  and local recovery on conflicts; re-read before reconciling stale content.
- `media_dj_mix_story_compile` immediately validates source context, confirmed
  cue locks, prompts and nearest export frames. Its digest fences the saved
  script and timing; it does not queue GPU work. Partial readiness does not
  prove that the entire recording has a reviewed story.
- Read `media_dj_mix_comfy_capabilities` for registered workflow graphs, exact
  node/model readiness and allowed settings. Compile the saved revision, seeds,
  recipe and optional Story binding with `media_dj_mix_comfy_compile`. Review
  the resolved prompt and immutable digest before submitting compute.
- Obtain cost authorization within the user's existing scope. Comfy submission
  requires `acceptUnquotedCost:true`; a subscription or configured account is
  not proof of zero cost. The separate quoted generation bridge requires its
  exact shot quote and approved amount/settings. Never bypass a quote/cap by
  switching to another route or ask for credentials in chat.
- Reuse stable operation IDs after an uncertain submission. Inspect project-owned
  durable jobs before retrying. Queued, unknown, failed and ready-for-review are
  different outcomes; a playable candidate requires local verified media custody.

For a long programme, read the workflow contract's long-form coverage and
generation guidance. Plan distinct visual actions before opening more compute.
Inspect the actual last used frame and a candidate's delivered interval for
identity drift, unintended holds, recurring compositions and edge artifacts.
After a repeated failure, change the shot or supported native duration and
verify a bounded candidate before extending its descendants.

For a local editorial camera move, use `media_dj_mix_still_motion_create` or
`/dj-mix-motion` with an admitted still, exact frames/fps/raster, movement and
source attribution. Preserve its `editorial-motion` lineage and inspect the
candidate before placement. This route uses local FFmpeg compute.

## Continue, place and export

- First-image conditioning carries one still. A registered first/last-frame
  workflow conditions two endpoints without guaranteeing exact endpoints,
  identity or motion. Clean-frame relay uses `media_dj_mix_continuity_extract`
  to retain the parent hash and actual source frame/PTS before overlays; inspect
  that frame before reusing it. It does not carry multi-frame latent history.
- Timed prompt travel is workflow-specific. Current registered LTX adapters use
  one narrative prompt and reject unsupported timed schedules. Longer passages
  require reviewed continuations and editorial assembly.
- Place reviewed completed Story candidates with `media_dj_mix_story_place`
  against the current revision. It verifies script, context, provenance and the
  frozen audio range. It uses the clip once; do not stretch or loop a short
  candidate to imply a completed long passage.
- Preserve output-bound `provenanceRefs` with retained sources and clear them
  when replacing a source. Verify immutable records and output bytes using
  `media_dj_mix_provenance_get`. Legacy assets do not acquire invented history.
- Re-read the saved draft before rendering. Pass exact `expectedRevision` and
  `expectedSha256`; make a bounded proof before a full export. Proof and full
  requests need distinct effective render identities. Check sidecars and
  referenced provenance before accepting cache reuse or export completion.
- Verify actual duration, raster, frame rate, codecs, complete decode, source
  clocks, representative joins and soundtrack alignment. Preserve unresolved
  royalty allocations rather than inventing shares. Technical checks, creative
  approval and broadcast approval are distinct. The final upload/publication
  follows the user's explicit scope.

Keep a clip's generated extent separate from its placed extent. A reviewed safe
prefix can retain the complete immutable output while using fewer frames. Relay
from the last frame actually used by the edit, with native sampling and programme
frame rate recorded explicitly. Preserve the raw generation parent when an
authored cut or verified display derivative changes the selected picture.

For scene and internal shot joins, use **Production → Transitions** or the
revision-bound production-context transition page. Inspect the actual ending
and beginning frames and distinguish the intended treatment from the footage.
Record the story and timing reason for any deliberately abrupt cut. Before
smoothing, verify the two moving source handles and compare a bounded
before/after proof at the same programme frame and soundtrack position. A
one-sided grade or blur is not an overlap. Keep unconfirmed musical timing
visible and out of snap targets.

## Layered production and full-mix review

Read the [production layer contract](../../docs/product/dj-mix-production.md)
when adding narration, credits, bilingual lyrics or picture overlays. Use the
optional source-hash-bound `draft.production` and the existing revision-fenced
save; there is no separate production store. Import additional audio with
`media_dj_mix_audio_asset_import`, retaining its returned custody hash and duration.
Keep the recording unchanged; gain, fades and recording ducking are explicit.

Recording times remain stable when preroll/postroll is added. Only program
compilation applies the preroll offset. Use Fit full mix to restore the complete
recording view, then zoom or capture a candidate note, mood change, transition or
performance event at the playhead. A review annotation is not a confirmed beat.
Keep the master waveform visible as the timing anchor. Expanded detail and layers
share the same time window; wider-than-120-second views use the measured overview.
Use optional Follow playback for playback navigation, manual pan to suspend it,
and the vertical splitters/Reset panel sizes for the task. These are local view choices.
If another session saved a newer draft, preserve local edits and playback while
reviewing the newer revision; do not overwrite it from an older schema.

Bind lyric originals to the exact linked source version and metadata snapshot;
authored translations are separate fields with the opposite language per line.
Empty metadata is unknown, and neighboring bilingual source lines need not be
translations. Candidate lyric events are review material. Mark `review: confirmed`
only after checking sung words, performed timing and translation together; final
rendering refuses enabled unconfirmed lyric events. Turn `lyricsEnabled` off to
retain candidates while exporting clean video. Keep ASR evidence and uncertainty.
Credit actual used tools, assets and contributions without inventing endorsement
or financial shares. Verify a bounded layered proof before a full export.

Save the user's character, style, motif and chapter direction in `designContext`.
Read `media_dj_mix_production_context` against the exact saved revision/digest,
page chapters as needed and inspect truncation/review flags. Keep a loose, playful
story separate from literal lyric illustration unless the user requests otherwise.
Choose an explicit generation route per intended work: Aethr account/catalogue
reads use the connected Aethr service or configured Solunaria bridge; AIMVS fal
and Comfy tools remain distinct execution lanes. Verify actual reference custody,
provider upload, supported options and quote rather than inferring readiness from
a saved design choice. The context reader never authorizes or starts generation.

## Runtime integrity and failures

Package clean committed source or an explicitly recorded immutable checkpoint;
keep its manifest and exact source SHA. Do not disable source guards, broaden
intake roots or expose credentials to browser code. Machine-only launcher,
provider settings and credential locations belong in protected local runtime
references, not this portable skill.

The optional [standalone MCP helper](scripts/call-mcp.mjs) reads the installed
skill's machine-only `references/runtime.json` and uses its absolute `launcher`
and `sourceRoot`. The launcher verifies source and loads protected server
configuration. Use `node scripts/call-mcp.mjs media_capabilities_get` and
`node scripts/call-mcp.mjs list` to inspect that process. Pass tool arguments in
a JSON object file. Verify the attached host and Studio separately before
claiming that they use the same release.

Audio custody/cache/decoder failures retain their `audio_analysis_*` or
`audio_detail_*` classification through MCP. Investigate source drift or invalid
artifacts before retrying; rewriting evidence or choosing another recording
does not recover the original identity. Reconcile the same durable operation
when rendering/generation outcomes are ambiguous.
