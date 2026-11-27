<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# AIMVS weekly broadcast runbook

Status: current, 2026-11-14. Owner: AIMVS production. Scope: one weekly
compilation from Showrunner intake to an OCME playlist and a broadcast-ready
wheel, using the surfaces that exist in this repository. Steps 7–8 run in the
external Showrunner / broadcast systems, not here.

## Programming the broadcast clock

Choose a slot in 30-minute increments. The saved sequence and compiler are the
timeline for both Current order and the draft render. Preserve every video and
leave space for the opening, 0.1-second pauses and the short station sign-off.
Apply the existing 0.5-second fades at the joins. Move whole videos between
shows if a slot is over.

Use Rotate bumpers to draft interludes after alternating runs of two and three
videos. The rotation starts with recent station assets and reaches into the
archive about every fourth interlude when available. Vary the first archive
slot across shows so shorter shows get a turn. A World Premiere ident
belongs immediately before its premiere. Keep new releases together on the
premiere show and repeat a music video only if the operator explicitly
changes that policy. Audition the station clips, retire time-sensitive promos
and review any adjacent bumpers before saving.

Keep the opening short and make the last 15–30 seconds part of the show's
look. For spare time use a cleared station promo or a reviewed generated
asset at a chapter break. Import generated results as dated source assets
with their provider and workflow evidence, then fit them on the same clock.
Keep three distinct, cleared premiere idents at the same frame count. Rotate
them in playlist order, with a per-premiere override during editorial review.
Use the final motion assets for the opening, intermissions and sign-off before
asking for the running-order approval. Verify every source plays in the pop-out
and keep its content hash with the saved plan. Keep any browser compatibility
conversion as the source for both review and rendering.

When an edit replaces, reorders or retitles programme material, recheck the
frame clock and any on-screen title or next-video announcement before export.
Check fades, each join and the encoded master against the approved revision.
Record technical QC, playlist approval, rights and scheduling evidence.

## Replacing a DJ Sets wheel close to airtime

1. Open the [DJ Sets editor](http://127.0.0.1:8089/), edit the affected show,
   then save. Use **Current order** in its player to audition the complete cue
   list, including the opening, interludes and sign-off.
2. Open **Render…**, select the changed show and use the **Broadcast** audio
   profile. Keep picture re-encode off for an ordinary order edit. Unchanged
   segments reuse verified render files, and saved segment gains follow retained
   footage. Open **Last render** and check the resulting cues and broadcast
   master before preparing delivery.
3. Choose **Prepare delivery** on the show. Use the returned versioned MP4
   path for upload and the CSV to update the Showrunner playlist. The cue JSON
   preserves the editor revision, master hash, exact frame timings, and ordered
   content and creator DIDs for comparison. The MP4 path stays tied to that
   version when a later render replaces the current master.
4. In Showrunner, verify the saved order and Registry DIDs against the cue
   sheet, approve the playlist revision, then replace its wheel with the
   prepared MP4. Confirm the new wheel hash and HLS status before attaching
   it to the broadcaster. Read back the channel attachment and exact wheel
   version before handing it to the scheduler.

The browser flow works with the signed-in Showrunner operator. An installation
with the machine receiver and Studio service credentials configured can use the
`/api/local/dj-mix/deliver` and `/api/local/dj-mix/submit` endpoints for Studio
drafts. Retrying the same verified transfer can reuse its receipt after the
encode is queued. An expired multipart ticket renews under the same identity
on a receiver with the renewal fix.

## What each surface actually does

| Surface                                            | Does                                                                                                                                                         | Does not                                                                                                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Intake upload** (`?station=showrunner` → Intake) | Streams the selected file to `/api/local/intake/source/stream`, verifies length + SHA-256, probes it with ffprobe, and returns custody evidence.             | Create a generation job or a compilation draft; verify declared creator email/DID.                                                                                            |
| **Downloads** (`?station=showrunner` → Downloads)  | Shows a preview queue of approved submissions.                                                                                                               | Transfer bytes. The Showrunner transfer API is not configured; every entry stays preview-only.                                                                                |
| **Compilation draft** (Compilation station)        | Opens an existing draft, edits it, saves with a revision fence.                                                                                              | Create a draft from a source picker. The empty state names the batch / `media_compilation_draft_save` path. The server accepts `expectedRevision: 0` to create on first save. |
| **Split sheets** (`?station=showrunner` → Splits)  | Shows split allocations for a work as `unbound` until a Showrunner identity binding exists.                                                                  | Pay, mint identifiers, or route playout revenue.                                                                                                                              |
| **Final review / final wheel**                     | Records approvals and holds, renders the wheel, writes `final-wheel.json` + `showrunner-playlist-handoff.json`, and returns `playlist.status=handoff_ready`. | Call Showrunner or publish to the broadcaster. The playback/publication writes are the operator's external step.                                                              |

## Roles

| Role                | Owns                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Operator            | Compilation order, transitions, overlays, audio mastering, the final export decision.                             |
| Curator             | Editorial/rights sign-off, hold resolution, and label verification.                                               |
| Showrunner operator | The external Showrunner MCP calls: `showrunner_save_compilation`, `showrunner_upload_media`, broadcaster publish. |
| Broadcast operator  | HLS readiness, channel schedule, and playout confirmation.                                                        |

## Process

1. **Intake** — two supported paths:
   - Showrunner batch downloads land in the configured intake root outside this
     UI. The files and `_manifest.json` stay under the operator's local media
     folder.
   - UI upload: open `http://127.0.0.1:5176/?station=showrunner`, Intake tab.
     Declare work title, artist, creator email and creator DID (both declared,
     not verified), select the file, and submit. The route returns an admission
     with the source SHA-256 and the measured probe; no job or draft is created.
     The stream route takes bytes, not a path, so intake-root containment applies
     to the path-based and batch intake routes rather than to this upload.

2. **Curator branding review** — open
   `http://127.0.0.1:5176/?station=branding`:
   - Every incoming video shows its proposed title, artist and handle from the
     label manifest (or a filename proposal).
   - Click **Validate with SIGNAL**. The curator sees the dossier, source links
     and conflict/open-question notes from the SIGNAL research corpus.
   - Correct title, artist or handle inline and **Save**. Approval is refused
     until the label has a `verified` or `needs_review` SIGNAL validation;
     `unverified` and `unavailable` cannot be approved.
   - **Research creator** creates a SIGNAL Research Monster topic for a label
     with no dossier; open the returned topic to run the research.
   - **Approve validated** approves the reviewed labels. The re-brand action
     then starts the finishing job using only approved labels and writes the
     curated output folder.

3. **Brand and label** — run the batch finishing path:

   ```bash
   pnpm exec tsx scripts/brand-showrunner-batch.mjs \
     --manifest <brand-manifest.json> \
     --out "<intake>/_branded_week_<date>" \
     --platform X --handle @aimvshow
   ```

   Every result must carry the `aimvs-music-video-v1` template and the
   channel-mark/opening/closing overlays. The script also accepts `--preset`,
   `--results` and `--force`.

4. **Compilation draft** — a draft is created by the weekly Showrunner batch or
   by the `media_compilation_draft_save` MCP tool with `expectedRevision: 0`.
   Open the existing draft from the **Saved compilation draft** selector in the
   Compilation station and save every change with the revision fence. The NLE
   does not offer a source picker that creates a draft; that is a named gap in
   [the audit record](../delivery/studio-independent-audit-2026-11-14.md).

5. **Final review** — open
   `http://127.0.0.1:5176/?station=compilation&projectId=<projectId>&finalReview=1`
   - Operator and Curator set their names, decision and notes.
   - Resolve every source hold (the screen refuses export while any remain).
   - Fine-tune per-boundary transitions, overlay treatment, target LUFS,
     true-peak and encoder.
   - Edit the OCME playlist title, genre and description.
   - Choose whether the approved playlist publishes to the broadcaster. That
     choice is carried into the handoff; publication happens in Showrunner.

6. **Final wheel** — **Finalize and queue OCME playlist** re-hashes every source
   against the saved draft, renders the wheel, and writes:
   - `compilations/<compilationId>/output.mp4`
   - `compilations/<compilationId>/final-wheel.json`
   - `compilations/<compilationId>/showrunner-playlist-handoff.json`

   The response binds the wheel SHA-256 and returns `playlist.status=handoff_ready`.
   No Showrunner call is made here.

7. **OCME playlist (external)** — validate the handoff, then run the Showrunner
   operator step with a live Showrunner session:

   ```bash
   SHOWRUNNER_UPLOAD_ROOTS="<abs upload root>[:<abs root>...]" \
     pnpm run handoff:validate --handoff compilations/<compilationId>/showrunner-playlist-handoff.json
   ```

   - Call `showrunner_save_compilation` with `handoff.saveCompilation`.
   - Read `playlistId` and `playlistDid` from the response.
   - Call `showrunner_upload_media` with `handoff.wheelUpload`, substituting the
     returned id and DID.

   These are Showrunner MCP tools, not tools of this server. Media Studio does
   not observe the publication result and must not display one.

8. **Broadcast (external)** — confirm HLS status `ready`, the channel binding
   and the scheduled slot. The channel runtime owns the playout fallback.

## Refusal classes in this repository

| Refusal                                 | Meaning                                                                                                              |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `branding_research_validation_required` | A label cannot be approved until SIGNAL returns `verified` or `needs_review`.                                        |
| `branding_review_stale`                 | Another curator changed the label after this screen opened; reload before saving.                                    |
| `branding_source_outside_media_roots`   | The source path is outside the configured intake roots.                                                              |
| `no_approved_branding`                  | Re-brand was requested with no approved, research-reviewed labels.                                                   |
| `final_review_blocked`                  | Missing approval, unresolved hold, invalid transition, playlist title or audio target.                               |
| `final_review_stale`                    | The submitted review differs from the persisted draft review.                                                        |
| `final_review_not_persisted`            | Finalize ran before a review was saved.                                                                              |
| `final_review_invalid`                  | The review payload failed schema validation.                                                                         |
| `draft_changed_elsewhere`               | The draft moved after the review opened; reload and review the new revision.                                         |
| `finalization_source_missing`           | A source or audio file is no longer readable inside the intake roots.                                                |
| `finalization_source_digest_mismatch`   | A source changed since the draft was saved; it is not the media the review approved.                                 |
| `invalid_render_plan`                   | The render route refused a plan that failed strict validation.                                                       |
| `source_media_file_name_invalid`        | Streamed intake arrived without a source file name.                                                                  |
| `source_media_request_invalid`          | Streamed intake arrived without a request body.                                                                      |
| `local_operator_required`               | A local route was called without the loopback sidecar operator identity.                                             |
| `authentication_required`               | The live Showrunner routes need a Sentinel session; supply `SHOWRUNNER_STORAGE_STATE` or `SHOWRUNNER_COOKIE_HEADER`. |

## MCP parity

| UI action                         | MCP tool                                                                |
| --------------------------------- | ----------------------------------------------------------------------- |
| Read final review and blockers    | `media_compilation_final_review_get`                                    |
| Save approvals/holds/mastering    | `media_compilation_final_review_save`                                   |
| Render wheel + playlist handoff   | `media_compilation_finalize` (`confirm:true`)                           |
| List incoming branding labels     | `media_branding_review_list`                                            |
| Save a curator label correction   | `media_branding_review_save`                                            |
| Validate labels with SIGNAL       | `media_branding_validate`                                               |
| Create a SIGNAL research topic    | `media_branding_research_topic_create` (`confirm:true`)                 |
| Start the approved-label re-brand | `media_branding_rebrand` (`confirm:true`)                               |
| Read the re-brand job             | `media_branding_job_status`                                             |
| Save draft edits                  | `media_compilation_draft_save`                                          |
| Write OCME playlist               | `showrunner_save_compilation` (external Showrunner MCP)                 |
| Upload/link the wheel             | `showrunner_upload_media` (external Showrunner MCP, `kind:"show_reel"`) |

## Verification

```bash
pnpm run check
pnpm exec vitest run tests/unit/final-review.test.ts tests/unit/mcp-final-review.test.ts
pnpm run test:mcp
pnpm run test:showrunner:automation
pnpm exec playwright test e2e/branding-review.spec.ts e2e/final-review.spec.ts \
  e2e/compilation-drafts.spec.ts e2e/showrunner-workspace.spec.ts
```

The branding E2E covers SIGNAL validation, inline correction, approval, re-brand
job progress and the empty intake. The final-review E2E covers the blocked
state, both approvals, hold resolution, LUFS change, final wheel result and the
emitted handoff. `test:showrunner:automation` runs the one-click package against
fixtures and asserts that an unbound registry roundtrip never reports
`published`.
