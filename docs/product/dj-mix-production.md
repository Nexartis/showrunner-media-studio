# DJ mix production layers

<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

The DJ mix production model adds independently editable visual layers, narration,
bilingual lyric pairs, credits and review annotations around one unchanged
recording. It is optional: existing drafts retain their sequential visual regions
and recording playback without an implicit program offset or extra sound.

## Recording and program clocks

`draft.production.sourceSha256` binds the exact single recording at offset zero.
`program.prerollSeconds` and `program.postrollSeconds` add time around that recording.
Recording-relative track boundaries, musical cues, lyric times and annotations
keep their original values. The export compiler maps a recording time to program
time by adding preroll. A program-relative title at zero belongs to the preroll;
a recording-relative title at zero begins with the original audio.

For example, an 8-second preroll places recording 25:30 at program 25:38. This
does not trim the source, repair a live stop/start, stretch music, or select a
mastering candidate. A mastered version remains a separate audio-custody choice.
Program duration includes the complete recording and its existing quiet tail,
then the chosen postroll.

## Layers and media custody

- `videoLayers` are ordered, separately enabled groups of image/video clips.
  Each clip carries its file path, SHA-256 and byte length, timing, fit, position,
  size, opacity and fades. Position keyframes use clip-relative time. Video
  source duration and in-point bound playback; repeating a source is explicit.
- `audioLayers` hold separate narration or callout clips. Gain and fades are
  editable. `duckRecordingDb` attenuates the recording only when explicitly set;
  attack and release describe its envelope. Added audio is summed without
  automatic normalization or limiting, so check the output peak after gain
  choices. Adding a callout never changes the original source file or the
  recording's timestamps.
- `textOverlays` carry labels, callouts and credits with explicit clocks and
  position/fade controls. Credit actual used tools and contributions; a software
  logo or fictional cameo does not create a royalty share or endorsement.
- `annotations` keep notes, mood changes, transitions and performance events at
  a point or range. Candidate and confirmed review states are distinct from
  verified musical cue locks.

Import added audio through the local audio-assets route or
`media_dj_mix_audio_asset_import`; visual assets use the existing visual-media
import. The server contains files within configured media roots, hashes admitted
bytes and verifies probe results. Draft persistence rechecks root/file boundaries;
render admission verifies hashes, sizes and source durations, including cache
reuse. Paths from a draft are not permission to read arbitrary files. A changed
or missing asset is a classified failure, not a request to substitute a file with
matching text or a similar filename.

## Bilingual lyrics

Each lyric event binds a project track and its exact library version, audio hash
and metadata snapshot. `sourceText` must occur in that pinned lyric metadata.
`sourceLanguage` and `translationLanguage` are opposite `es`/`en` values. The
original and authored translation remain separate fields. An English line next
to a Spanish line in source lyrics is not automatically its translation.

`lyricsEnabled` controls display/export without deleting the lyric review work
(default `true`). Turn it off to keep candidate cues while exporting clean video.
Source bindings remain validated when display is disabled.

A candidate event is review material. `review: confirmed` means the original
words, performed timing and authored translation have all been reviewed; source
metadata alone does not establish any audible occurrence. When lyrics are enabled,
final rendering refuses candidate events instead of silently presenting them as
finished subtitles.
Keep ASR/model confidence, source alignment and listening evidence in the review
package; do not convert a detection score into human approval. Missing source
lyrics remain unknown rather than an instrumental classification.

The caption export escapes subtitle control syntax and preserves Spanish
accented text. Short readable phrases, an original-first hierarchy and space
around faces and labels are preferable to dense bilingual blocks. Word-level
karaoke requires trustworthy word timing beyond a coarse phrase interval.

## Reviewing sound, picture and context

The master recording waveform remains in the layer timeline when expanded audio
is closed. Fit full mix restores the complete source range. Expanded audio and
layers share one time window; detailed measurements load for windows up to 120
seconds, while wider windows show the measured overview. A cached overview can
be read without enabling audio-reactive visual processing. Missing analysis is
reported explicitly rather than replaced with synthetic waveform data.

Follow playback is optional and moves the viewport during playback, never the
recording position. Manual panning suspends follow. Vertical splitters resize the
audio detail and timeline panels; local preferences persist across reloads and
Reset panel sizes restores the balanced view. These controls do not change the draft,
recording levels or export clock.

`designContext` stores the universe, tone, visual style, continuity, characters,
recurring motifs, things to avoid, chapter intentions and hash-bound reference
choices. Its default lyric approach is `motif-led`: use a few visual rhymes and
an emotional arc, leaving space for performance and playful movement. Candidate
lyrics do not dictate literal shot timing. A selected reference is not an approved
shot, a provider upload or a guarantee of character continuity.

`media_dj_mix_production_context` requires the exact saved revision and digest.
It returns bounded chapters, source snapshot identities, lyric and annotation
review states, design direction, reference custody status and live local API
readiness. `chapterOffset`/`chapterLimit` page chapters (maximum 50); original
source prompts/lyrics require `includeSourceText`. Counts and truncation flags
identify bounded event lists. The read submits no generation and grants no
approval. Private paths and recognizable credential patterns are omitted from
the exported context.

`generationRoute.provider` is `unselected`, `aethr`, `fal` or `comfy`. An explicitly
selected route must match the execution lane; legacy unselected projects retain
their existing behavior. Aethr uses its connected service or configured Solunaria
bridge, with its own account, catalogue, owned references and quote. The local
fal quote/submit and Comfy workflow APIs are separate. AIMVS cannot establish
external Aethr readiness from a configured fal key, nor does a local asset ID
establish an Aethr upload. Check current capabilities and exact costs on the
chosen route before submitting work.

## Operator and MCP sequence

1. Read the active runtime capabilities and source commit, then get the latest
   saved draft. A previously connected MCP process can have an older schema even
   after a new runtime is installed.
2. Import media; retain the returned hashes, dimensions or duration and custody
   paths. Keep the recording immutable and source-relative notes intact.
3. Author the optional production model and save through the existing draft-save
   tool using `expectedRevision`. There is no parallel production document store.
4. Re-read the saved revision and digest. Make a bounded proof before a full
   render; inspect stacking, intro/program timing, captions, voice/music balance
   and the final audio tail. Validate actual output rather than the requested
   settings alone.
5. Check exported sidecars and technical QC. Preserve unresolved financial
   allocations. Creative review, technical QC and broadcast authorization are
   separate outcomes.

## Replaying the finished encoded assembly

A finished edit can be saved in a separate DJ mix draft with an
`encodedAssembly` binding. It pins the source project revision, program WAV
digest, edit evidence, ordered picture-only H.264 parts with integer frame
ranges, and a donor containing the finished AAC stream and MP4 chapters.
The picture and soundtrack must be available as individually verified local
inputs. The complete delivered film is the output of this operation.

Save the derivative with the ordinary revision-fenced draft service. Render its
full saved revision through the DJ Mix export endpoint or
`media_dj_mix_render`. The assembler copies the encoded streams and verifies
every picture timestamp, AAC packet payload and timing, chapter metadata, and
full-file decode before promotion. An optional expected output digest makes
container byte equality a regression gate. Repeating the saved render request
verifies both input and promoted artifact digests before returning it.

The saved assembly is a locked replay of authored picture parts. To revise
effects, source handles, titles or timing, edit the source project and prepare
a new set of parts. Drafts without this binding keep their editable render path.

## Limits

These are bounded production lanes, not a replacement for a full DAW or NLE.
The model supports up to eight video and eight added-audio layers, 128 clips per
layer, 128 text overlays, 2,048 lyric events and 4,096 annotations. Each preroll
and postroll is bounded to 300 seconds. The continuous source recording remains
single and unchanged; its preserved waveform and timeline are the review anchor.

Automatic lyric transcription, reliable word alignment, singing-language review,
new character footage and final long-form creative approval are not established
by the production schema. External analysis can prepare candidates, but a final
film still needs reviewed words, timing, shots, voice performance and attribution.

See [the main DJ workflow](dj-mix-workflow.md) and the portable
[AIMVS DJ mix skill](../../skills/aimvs-dj-mix/SKILL.md).
