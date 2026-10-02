<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
# Weekly compilation drafts — verified repair state

The operator explicitly authorized ownership of `fix/weekly-compilation-drafts` on 2026-10-02. This branch repairs desktop/AgentOS editing and persistence, not broadcast approval, final export, publication, production deployment or a merge to `dev`.

## Working operator surface

The Compilation NLE loads real saved `aimvs-compilation-draft/v1` specs from the canonical tenant-owned SQLite store. Five weekly choices contain 41 unique full-length videos, distributed 8/12/8/6/7. Their durations including draft transition overlaps are 31:51.55, 33:11.79, 29:33.88, 29:26.34 and 29:58.26. Their sequencing is a reversible first draft, not an operator-approved running order.

List/load/save controls exist in the native editor, Director Co-Pilot and MCP (`media_compilation_draft_list`, `media_compilation_draft_get`, `media_compilation_draft_save`). Saves require an expected revision, retain immutable history, reject concurrent stale changes, and replay unchanged retries. Tenant isolation, source-root containment, source lineage and existing review holds are enforced. Credit edits remain candidates; they do not rewrite labels burned into source videos.

Demo clips require explicit `?demo=1` in the Compilation NLE. No extra logo, title overlay, fake waveform or placeholder announcer is added to real weekly drafts. OAEI evidence distinguishes saved revision/hash from an approval receipt. Read-only/negative chat requests cannot initiate rendering; render/export intents request operator review rather than execute. Loaded weekly drafts remain final-export-held.

The desktop proxy permits loopback-only live-update sockets and relays Vite HMR bidirectionally. This fixes a verified native reload loop: an HTTP-only upgrade appeared open but immediately closed abnormally. Foreign origins, non-loopback upstreams and arbitrary socket protocols remain refused.

Native visual QA also exposed the Director's intrinsic content height stretching the preview grid beyond the timeline. The grid now bounds its rows, inspector and Director content scroll independently, and narrow screens stack the panels. Short windows scroll the workspace instead of compositing the preview over the timeline. The source image keeps its original proportions; this is editor layout only, not a change to video branding.

## Verification on this desk

- Full validation passed before the final native-socket/database refinements; foundation validation passed again after them. Unit and desktop suites, type checking, lint, build, design-token ratchet and fleet conformance passed. Desktop suite: 21 tests.
- The weekly-draft browser test passed on desktop and mobile layouts, loading actual persisted weekly drafts rather than substituting demo media.
- Native QA saved a reversed first pair as revision 2 and reopened it. Restoring the original order exposed the old unique-content constraint; migration 9 permits equal content at a new revision while retaining immutable spec IDs and foreign-key targets.
- The real database was backed up before migration. All 42 existing spec records compared byte-for-byte equal afterward; foreign-key check had no violations. Draft 1 then saved and reopened as revision 3 with original SHA-256 `2f7c6000bd3a92ff4c4f96abd34ed63907ddfdaa87740854269795a03e7feff8`. All eight holds persisted; other weekly drafts were untouched.
- MCP application-level lifecycle tests passed. Clean-HEAD stdio qualification found the entry point omitted the configured intake roots when constructing the draft service; the entry point now passes the same roots to both editing and rendering. Subsequent real stdio qualification listed and loaded all five drafts, replayed an unchanged save, rejected a stale changed save and reopened revision 3 after a process restart.
- Native source video playback was visually verified. Health reporting now distinguishes explicit local runtime source configuration from random Miniflare development version metadata; deployed Worker tag verification remains strict.

## Broadcast holds remain explicit

Existing branded sources are preserved, not asserted to match the approved finishing treatment. Three originals still require branding/labeling inside AIMVS Media Studio. Creator/social/title evidence and exact-format clearance remain held across all 41 videos. In particular, the existing branded copy of **The Blessing Goes with You** burns **The Long Ripening**; its original is selected instead and remains finishing-held. No rights approval, registry clearance, master export or publication was performed.

The week's source inventory and custody/evidence reports are local operator media under `Downloads/This Weeks Show`, outside this source repository. No creator personal data or media payload is checked into the repair PR.

Identity-provider gap is separate from editing persistence: `src/routes/+layout.server.ts` requests `locals.platformServices.showrunnerIdentityBinding.resolveBinding`, but the inspected local/cloud provider construction in `src/hooks.server.ts` and `src/lib/server/platform-service-adapters.ts` supplies no such resolver. The existing path fails closed. No operational alternate membership binding was found in this checkout; environment labels and a successful local save are not OCME identity or Avatar acceptance evidence. This repair does not fabricate that provider or clear the resulting identity/registry holds.

## Authority and recovery

Ownership occupancy: `01M3Y4YWFYPAVGFT4FE5R0JN8T`. The human confirmation was recorded in the workspace and a signed authority receipt was issued (`rc-06GFRM40YMY3AZRN601VDDC3R4`). Independent receipt verification was refused because the verifier lacked signer-trust read permission; issuance is not described as verified approval. Direct human authorization, not a draft hash or a fabricated chat receipt, is the branch authority.

The previous installed desktop bundle and the pre-migration database backup remain recoverable under the workspace `.ozzydev/tmp/`. No unrelated working-tree edits or media were removed. The rebuilt local native app is installed at `/Applications/Showrunner-MediaStudio.app` and attaches to this checkout's owned local runtime.
