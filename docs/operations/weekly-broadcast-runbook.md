<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
# AIMVS weekly broadcast runbook

Status: current. Owner: AIMVS production. Scope: one weekly compilation from Showrunner intake to an OCME playlist and a broadcast-ready wheel.

## Outcome

A weekly compilation is produced, reviewed by the Operator and Curator, rendered as a final wheel, and handed to Showrunner as an ordered OCME playlist. The wheel is linked to that playlist only after the playlist returns its id and DID. Publication to the broadcaster is an explicit final-review choice.

## Roles

| Role | Owns |
| --- | --- |
| Operator | Compilation order, transitions, overlays, audio mastering, final export. |
| Curator | Editorial/rights sign-off and hold resolution. |
| Showrunner operator | `showrunner_save_compilation`, wheel upload/link, broadcaster publish. |
| Broadcast operator | HLS readiness, channel schedule, playout confirmation. |

## Process

1. **Intake** — Showrunner assignments are downloaded into the configured Studio intake root. The source files and `_manifest.json` stay under the operator's local media folder.
2. **Curator branding review** — Open `http://127.0.0.1:5176/?station=branding`:
   - Every incoming video shows its proposed title, artist and handle from the label manifest (or a filename proposal).
   - Click **Validate with SIGNAL** (or **Validate all**). The curator sees the dossier, source links and conflict/open-question notes from the SIGNAL research corpus.
   - Correct title, artist or handle inline and **Save**. Approval is refused until the label has a `verified` or `needs_review` SIGNAL validation; `unverified` and `unavailable` cannot be approved.
   - **Research creator** creates a SIGNAL Research Monster topic for a label with no dossier; open the returned topic to run the research.
   - **Approve** the labels the curator has reviewed. **Re-brand approved** starts the finishing job using only approved labels and writes the curated output folder.
3. **Brand and label** — Run the batch finishing path:
   ```bash
   pnpm exec tsx scripts/brand-showrunner-batch.mjs \
     --manifest <brand-manifest.json> \
     --out "<intake>/_branded_week_<date>" \
     --platform X --handle @aimvshow
   ```
   Every result must carry the `aimvs-music-video-v1` template and the channel-mark/opening/closing overlays.
4. **Compilation draft** — Create or open the weekly draft in the Compilation NLE. The draft preserves source custody and existing holds. Save every change with the revision fence.
5. **Final review** — Open:
   `http://127.0.0.1:5176/?station=compilation&projectId=<projectId>&finalReview=1`
   - Operator and Curator set their names, decision and notes.
   - Resolve every source hold (the screen refuses export while any remain).
   - Fine-tune per-boundary transitions, overlay treatment, target LUFS, true-peak and encoder.
   - Edit the OCME playlist title, genre and description.
   - Choose whether the approved playlist publishes to the broadcaster.
6. **Final wheel** — `Finalize and queue OCME playlist` renders the wheel and writes:
   - `compilations/<compilationId>/output.mp4`
   - `compilations/<compilationId>/final-wheel.json`
   - `compilations/<compilationId>/showrunner-playlist-handoff.json`
   The response binds the wheel SHA-256 and returns `playlist.status=handoff_ready`.
7. **OCME playlist** — With a Showrunner session:
   - Call `showrunner_save_compilation` with `handoff.saveCompilation`.
   - Read `playlistId` and `playlistDid` from the response.
   - Call `showrunner_upload_media` with `handoff.wheelUpload`, substituting the returned id and DID.
   - If `publishToBroadcaster` is true, the save workflow publishes the approved HLS-ready playlist. Unresolved matches block publication with `compilation_matches_unresolved`.
8. **Broadcast** — Confirm HLS status `ready`, the channel binding and the scheduled slot. The channel runtime owns the playout fallback.

## Refusal classes

| Refusal | Meaning |
| --- | --- |
| `branding_research_validation_required` | A label cannot be approved until SIGNAL returns `verified` or `needs_review`. |
| `branding_review_stale` | Another curator changed the label after this screen opened; reload before saving. |
| `branding_source_outside_media_roots` | The source path is outside the configured intake roots. |
| `no_approved_branding` | Re-brand was requested with no approved, research-reviewed labels. |
| --- | --- |
| `final_review_blocked` | Missing approval, unresolved hold, invalid transition, playlist title or audio target. |
| `draft_changed_elsewhere` | The draft moved after the review opened; reload and review the new revision. |
| `finalization_source_missing` | A source or audio file is no longer readable inside the intake roots. |
| `final_review_invalid` | The review payload failed schema validation. |
| `compilation_matches_unresolved` | The Showrunner rundown has unmatched rows; the playlist is saved but not published. |
| `idempotency_key_required` | Broadcaster publication was requested without a stable key. |
| `authentication_required` | The live Showrunner routes need a Sentinel session; supply `SHOWRUNNER_STORAGE_STATE` or `SHOWRUNNER_COOKIE_HEADER`. |

## MCP parity

| UI action | MCP tool |
| --- | --- |
| Read final review and blockers | `media_compilation_final_review_get` |
| Save approvals/holds/mastering | `media_compilation_final_review_save` |
| Render wheel + playlist handoff | `media_compilation_finalize` (`confirm:true`) |
| List incoming branding labels | `media_branding_review_list` |
| Save a curator label correction | `media_branding_review_save` |
| Validate labels with SIGNAL | `media_branding_validate` |
| Create a SIGNAL research topic | `media_branding_research_topic_create` (`confirm:true`) |
| Start the approved-label re-brand | `media_branding_rebrand` (`confirm:true`) |
| Read the re-brand job | `media_branding_job_status` |
| Save draft edits | `media_compilation_draft_save` |
| Write OCME playlist | `showrunner_save_compilation` |
| Upload/link the wheel | `showrunner_upload_media` (`kind:"show_reel"`) |

## Verification

```bash
pnpm run check
pnpm exec vitest run tests/unit/final-review.test.ts tests/unit/mcp-final-review.test.ts
pnpm run test:mcp
pnpm exec playwright test e2e/branding-review.spec.ts e2e/final-review.spec.ts e2e/compilation-drafts.spec.ts
pnpm run mcp:showrunner:test
```

The branding E2E covers SIGNAL validation, inline correction, approval, re-brand job progress and the empty intake. The final-review E2E covers the blocked state, both approvals, hold resolution, LUFS change, final wheel result and the emitted handoff. The Showrunner workflow test covers the approved playlist create and the broadcaster publish call.
