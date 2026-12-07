# Solunaria animated opening

[Full 1:04:57 candidate](</path/to/solunaria-workspace/_WORKSPACE-DOCS/SOLUNARIA-VIDEO-MIX-01/premiere-2026-11-21/Solunaria-The-Little-Glow-Animated-Opening.mp4>) · [64-second opening proof](</path/to/solunaria-workspace/_WORKSPACE-DOCS/SOLUNARIA-VIDEO-MIX-01/premiere-2026-11-21/Solunaria-Animated-Opening-Proof.mp4>) · [Picture contact sheet](</path/to/solunaria-workspace/musicvideoshow-media-studio/.media-studio/artifacts/intake/dj-squircle-2026-11-21-rec004/premiere-2026-11-21/si-cue-story/continuous-motion/generated-bridge-lab-2026-11-21/ltx-rendition-planning/intro-makeover/end-to-end-contact.jpg>)

The four opening acts keep their programme positions. The AI Music Video Show ident settles into view before the production line, the Solunaria title arrives over the moving coastline, and the Luna Vega and DJ Squircle typography enters in separate cues. Track one enters through a short twilight fade. The original voice timing and soundtrack are carried through the complete export.

## Studio and MCP trial

Open DJ Mix → **Export** → **Layered export review** in the [isolated Studio preview](http://127.0.0.1:53974/?station=dj-mix). The full candidate and its baseline produced one packet-change window from 0:00 to about 1:14. Both opening proofs could be switched in the same player. The full candidate loaded at 1080p. The newly encoded opening changes the video configuration, so Studio also reports full picture review. Sound packets and chapter timing match.

The matching MCP operation is `media_dj_mix_review_layers`. Its inputs are `baseline` and `candidate` objects with `filePath` and an optional `sha256`. It lists and compares the opening proofs through the actual MCP transport and refuses a supplied digest mismatch. [MCP trial receipt](</path/to/solunaria-workspace/musicvideoshow-media-studio/.media-studio/artifacts/intake/dj-squircle-2026-11-21-rec004/premiere-2026-11-21/si-cue-story/continuous-motion/generated-bridge-lab-2026-11-21/ltx-rendition-planning/intro-makeover/mcp-opening-review.json>) · [Source patch](</path/to/solunaria-workspace/_WORKSPACE-DOCS/SOLUNARIA-VIDEO-MIX-01/premiere-2026-11-21/iteration-workflow/Media-Studio-Layered-Review.patch>)

## End-to-end review

The new candidate passed native complete decode at 116,915 frames, 30 fps and 27 chapters. The full AAC packet and timing digest matches the previous master. All 25 track titles matched at two decoded witnesses each. Retained narrative checks included the late ident, the bass passage, the sunset invitation and the farewell. [Candidate-specific verification](</path/to/solunaria-workspace/musicvideoshow-media-studio/.media-studio/artifacts/intake/dj-squircle-2026-11-21-rec004/premiere-2026-11-21/si-cue-story/continuous-motion/generated-bridge-lab-2026-11-21/ltx-rendition-planning/intro-makeover/end-to-end-review.json>)

Two remaining editorial decisions are worth retaining in the next review. At **17:53**, the tight foreground framing makes the performance detail briefly hard to identify. The current picture sample shows overlapping foreground subjects, and the earlier full-film review did not establish an editor-style wipe there. At **1:04:31–1:04:32**, the Showrunner workflow plate is almost still while the viewer reads it. Any new movement should be tested against the readability of that demonstration.
