<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# AIMVS weekly broadcast runbook

Status: current, 2026-11-14. Owner: AIMVS production. Scope: one weekly
compilation from Showrunner intake to an OCME playlist and a broadcast-ready
wheel, using the surfaces that exist in this repository. Steps 7–8 run in the
external Showrunner / broadcast systems, not here.

## Programming the broadcast clock

The Operator chooses the running order and length through the selected cues.
The editor derives **Runtime** from their complete durations, the actual opening
and sign-off, and the 0.1-second pauses at 30 fps. It accepts compilations of any
length this order produces. The saved sequence and compiler drive both Current
order and the draft render. Apply the existing 0.5-second fades at the joins.

Preserve every curator-selected cue in its saved order and play it in full. Render
the actual runtime, including lengths outside 30-minute intervals. Runtime targets
and technical findings leave editorial changes to the curator. Legacy
`targetMinutes` values can remain in saved data as metadata.

- Give every opening, bumper, sponsor promo, premiere ident, and sign-off its
  own cue. One station cue uses one source and one continuous window. Never
  stitch several spots into one file or append a few seconds of another promo
  to make a cue fit. Keep music and station audio separate. Use the programmed
  fades to black and silence between sources. Never crossfade the two sources.
- Open the **Video** or **Bumper** menu on a row to search for a replacement
  for that slot. Opening, premiere ident and sign-off rows use the same picker.
  Use drag or the move buttons to change position. The Operator can reuse a
  bumper in multiple slots. Choose **Save order** to apply the draft.
  The curator can repeat cues within or across compilations. Programming audit
  and the render dialog show reuse warnings while the saved order stays
  eligible to render. A premiere ident belongs immediately before its video.
  The rotation action proposes an order for review.
- Use a short opening and a deliberate sign-off. Choose an interlude at a
  programme break for narrative or station context. If an authorized source
  trim is needed, record its original source hash, exact start, output frames,
  and resulting file hash. A single-source interval can be approved on that
  exact derivative. Approval never permits a composite.
- Generate each original ident or promo as a standalone deliverable with a
  brief for its role, duration, station typography and mark, audio and tone.
  Retain provider, workflow, rights, and source evidence. Review the full
  picture and audio, including the first and last frames, titles and spelling,
  clarity at playout size, loudness and peak, crop and cadence, and its join
  with neighboring cues. The Operator decides whether it is fit to use.
- Run **Programming audit** in the editor before a render. It surfaces source
  cuts recorded in the asset's JSON evidence and reports hidden composites,
  unreviewed windows, and repeat sources. Original stock without a derivative
  sidecar still needs a whole-spot audition. File hashes alone cannot tell you
  what appears in the frame. For a fail, re-fit the exact order and review
  **Current order** before creating a new candidate. Legacy masters remain
  available in **Last render** for comparison.

Source evidence is a JSON file next to the conformed spot, sharing its base
name. Record `sha256`, `frameCount`, and `sourceCuts` with the source `path`,
`sha256`, `sourceStartSeconds`, and `outputFrames`. Set `reviewedWindow: true`
only after the Operator accepts that exact single-source derivative. Never
fabricate the evidence or reuse a derivative after changing its cut recipe.

### Operator and agent controls

The editor's **Programming audit** opens the same report as
`GET /api/programming-audit`. Its agent action catalog is
`GET /api/operator-actions`. Use `dj_sets_replacement_options` to search the
choices for one cue and `dj_sets_replace_item` to preview a replacement.
Pass the returned revision and current media ID, then use `confirm: true`
when the Operator directs you to save. The standalone DJ Sets MCP uses the editor's
actual saved lineup, independently of the Studio SQLite DJ mix projects.

```bash
DJ_SETS_EDITOR_URL=http://127.0.0.1:8089 node scripts/dj-sets-mcp.mjs
```

The operator tools inspect, audit, preview, save, render, manage the render queue
and prepare Showrunner handoff. Preview and save accept the
selected order without a target runtime. Inspect `runtimeSeconds` in plan status
for the derived duration. Legacy `compilation.targetMinutes` is optional numeric
metadata and does not change the selected cues. Read or preview first. Send
the proposed order to the Operator for direction before a save. The write tools
require explicit confirmation and the saved revision. Render additionally
requires the exact current plan digest. Browser and direct render/mastering
commands enforce the same programming rules. An upload, broadcaster
attachment, or scheduled slot is a separate downstream action.

When an edit replaces, reorders or retitles programme material, recheck the
frame clock and any on-screen title or next-video announcement before export.
Check fades, each join and the encoded master against the approved revision.
Record technical QC, playlist approval, rights and scheduling evidence.

## Replacing a DJ Sets wheel close to airtime

1. Open the [DJ Sets editor](http://127.0.0.1:8089/), edit the selected show,
   then check **Programming audit** for cue and delivery metadata findings.
   Edits save automatically. Use **Current order** to audition every cue. Use
   **Add cue** or the same searchable picker on any existing row. Opening,
   premiere idents and sign-off can be moved, replaced or removed like every
   other cue. Confirm that **Saved order** is shown before closing the tab. Select **Showrunner cloud** in the catalog or cue
   picker to search the approved branded library. The local Showrunner
   connection uses `SHOWRUNNER_STORAGE_STATE` or `SHOWRUNNER_COOKIE_HEADER`
   configured for the workstation process. Browse **Cached Showrunner
   library** to search metadata from previously fetched pages. Add, replace,
   or drop a cloud video to download and verify that exact branded file
   before changing the draft. Completed downloads are available in **Local
   media** on later launches.
2. Choose **Render preview…** to render the saved show for local review. The
   compilation shows its running status, then **Play review render** opens the
   file in the same player. The review cut can surface the actual transitions
   while programming and delivery findings are still open. **Render queue**
   shows the running and completed jobs. Remove finished or failed entries to
   clear the queue. The job logs and media stay on disk.
3. Resolve the findings before opening **Render…** for broadcast. The shared
   house master is 1080p SDR BT.709 AVC at 30 fps with 48 kHz stereo AAC-LC at
   256 kb/s. Normalize the complete programme to −23 LUFS integrated (±0.5 LU)
   and verify the encoded file at or below −2 dBTP. At each join the picture
   fades out over 15 frames, holds black for three frames and fades in over 15
   frames. The pauses contain 4,800 silent PCM samples per channel. Leave
   picture re-encode off for an ordinary order edit. Open **Last render** to
   check the broadcast master before preparing delivery.
4. Choose **Publish handoff** on a matching mastered render to review the
   registered Showrunner track list, download the full programme rundown and
   open the Showrunner builder. Choose **Prepare delivery** on the show for
   a versioned broadcast package. Use the returned versioned MP4
   path for upload and the CSV to update the Showrunner playlist. The cue JSON
   preserves the editor revision, master hash, exact frame timings, and ordered
   content and creator DIDs for comparison. The MP4 path stays tied to that
   version when a later render replaces the current master. Check the package
   revision, plan digest and master hash before transferring it.
5. When the Operator approves a missing Registry entry, open **Showrunner
   track list** on the saved compilation. The CSV includes the registered
   works in running order. The full rundown preserves every cue and records
   which works appear only in the programme. This step creates no Registry
   upload record. In Showrunner, verify the saved order and Registry DIDs against the cue
   sheet, approve the playlist revision, then replace its wheel with the
   prepared MP4. Confirm the new wheel hash and HLS status before attaching
   it to the broadcaster. Read back the channel attachment and exact wheel
   version before handing it to the scheduler. Verify this wheel end to end
   before starting the next one.

After verifying the uploaded wheel hash, HLS playback and channel attachment,
reclaim the local wheel, its duplicate delivery copy and temporary render files.
Keep the saved order, original sources, plan and delivery receipts.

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
