<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Media Studio — current roadmap (2026-11-14)

Scope: the `feat/media-studio-refactor-train` working tree, PR
[#44](https://github.com/Nexartis/musicvideoshow-media-studio/pull/44) → `dev`.
This file supersedes `studio-independent-audit-2026-11-14.md` **as the plan**;
that document remains the audit record.

Sources: a fresh independent 3-round audit on the working tree (7 lanes, round 1;
fix lanes, round 2; adversarial re-audit, round 3). Every row below was
re-derived from code, not from a prior record.

## Definition of done for this PR

1. No P0/P1 integrity or honesty defect remains open in the tree.
2. Every prior review thread is answered with evidence and resolved.
3. `validate:foundation` + worker + e2e + docs + secrets + license are green.
4. Remaining work is either landed here, or recorded below with a severity and
   an owner. Nothing is left as an unstated follow-up.

## P0 — integrity / core loop

| ID      | Defect                                                                                                                          | Status after this wave | Evidence |
| ------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------- |
| P0-D1   | `prod` D1 binding reuses the `local`/`dev` `database_id`; nothing enforces the guard on a deploy path.                          | Blocked on provisioning + gate wired into deploy | `scripts/config-verify.mjs`, `wrangler.jsonc` |
| P0-RND  | HTTP finalize and MCP finalize build the renderer with different frame rate / font / dimensions, so one `compilationId` can be two different byte streams. | Fixed | `src/lib/compilation/render-options.ts` |
| P0-ART  | The final-wheel artifact route served whatever bytes were on disk, without checking the recorded `sha256` / `byteLength`.        | Fixed | `.../final-wheel/artifact/+server.ts` |

## P1 — broken workflow or misleading surface

| ID      | Defect                                                                                                        | Status | Evidence |
| ------- | ------------------------------------------------------------------------------------------------------------- | ------ | -------- |
| P1-LBL  | Branding validation graded the inventory label while saving the corrected one, so a corrected label kept another label's research result. | Fixed | `branding-service.ts` |
| P1-CON  | Rebrand job launch never re-checked media containment, so a narrowed root set could still reach ffmpeg.        | Fixed | `branding-service.ts` |
| P1-STA  | A healthy multi-item rebrand reported `failed` after item 1 of N and the UI stopped polling.                   | Fixed | `branding-service.ts`, `BrandingReview.svelte` |
| P1-AUD  | Audio custody could be replaced: a save that omitted `sourceSha256` re-hashed changed bytes and recorded the new digest. | Fixed | `compilation-drafts.ts` |
| P1-PLN  | Finalize passed `buildFinalPlan` straight to the renderer, skipping the plan schema that `/render` enforces.    | Fixed | `finalize/+server.ts` |
| P1-DRF  | The generic `/api/local/drafts` endpoint could create a compilation draft and bypass source validation + audio custody. | Fixed | `local/drafts/+server.ts` |
| P1-ORI  | A loopback `Origin` was accepted on hostname alone, so any localhost port/scheme could drive mutating routes.  | Fixed | `hooks.server.ts` |
| P1-WEB  | A configured webview origin allowlist was not exclusive.                                                       | Fixed | `hooks.server.ts` |
| P1-REF  | Reference-image intake had no platform authority decision before custody, and no local control-plane guard.    | Fixed | `projects/[projectId]/references/+server.ts` |
| P1-G3   | `media_broadcast_inspect` named caller-declared numbers `measured`, and could mint an approval from them.      | Fixed (marked declared) | `broadcast-receipt.ts`, `mcp/protocol.ts` |
| P1-VAL  | `validateBrandingReviews` wrote with a read-then-write upsert, clobbering a concurrent save.                    | Fixed | `branding-service.ts` |
| P1-BUD  | Reconcile silently dropped incurred spend when the reservation had already been released.                     | Fixed | `workers/generation/ledger.ts` |
| P1-REL  | A non-loopback `MEDIA_STUDIO_ORIGIN` made the desktop proxy forward off-box.                                  | Fixed | `desktop/src/server.ts` |
| P1-G5   | No MCP verb resolves `media-studio://` artifact URIs.                                                          | Fixed (resolver) | `mcp/media-studio.ts`, `protocol.ts` |
| P1-G1   | No UI source picker creates a compilation draft from admitted custody sources.                                 | Fixed (UI) | `CompilationWorkspace.svelte` |

## P2 — honesty, ergonomics, defence-in-depth

| ID      | Defect                                                                                                          | Status |
| ------- | --------------------------------------------------------------------------------------------------------------- | ------ |
| P2-G4   | `media_asset_analyze` fabricated `suggestedGenre = 'Electronic'`; `status: verified` / `broadcastReady` overstate ffprobe structure. | Fixed |
| P2-WIRE | MCP render wire accepted plans HTTP rejects (implicit transitions, boundary duration equality).                  | Fixed |
| P2-QUAL | Quality worker returned HTTP 200 for `unavailable`.                                                              | Fixed |
| P2-ASST | Assets worker DB/R2 failures were unclassified 500s.                                                             | Fixed |
| P2-OBX  | Post-v10 `enqueueOutbox` could re-drift `aggregate_type`; export then refused the whole bundle.                  | Fixed |
| P2-EXP  | Project export omitted `generation_jobs`, `idempotency_keys`, custody/approval/receipt tables.                   | Fixed (refuse when present) |
| P2-IMP  | Import re-inserted pending outbox effects, re-firing them in the destination.                                    | Fixed |
| P2-EVT  | `fixture_review_events.event_sha256` was copied, never recomputed.                                               | Fixed |
| P2-BODY | 15+ `/api/local/*` JSON routes still use raw `request.json()` without the bounded reader.                        | Partial — intake paths fixed; list below |
| P2-CASE | Forbidden media segments matched case-sensitively (`.GIT` on APFS).                                              | Fixed |
| P2-LINK | Intake hard-link path followed a symlinked locator and did not post-verify.                                      | Fixed |
| P2-TOK  | Design-token gate counted hex only in `.svelte`; `rgba()` and `src/app.css` were ungoverned.                     | Fixed (ratchet widened) |
| P2-UI   | "Handoff ready" ignored `playlist.status`; demo render claimed a master wheel; Settings claimed a read-back on first run; Auto-Distribute claimed saved state. | Fixed |
| P2-CFG  | `config:verify:deploy` was referenced nowhere; dev deploy ran ungated.                                           | Fixed (deploy precondition) |

## External gates (not code)

| ID   | Gate                                                                                                      | Owner |
| ---- | --------------------------------------------------------------------------------------------------------- | ----- |
| X-1  | Provision a distinct production D1 `database_id`, apply migrations, then `config:verify --env prod` → 0.    | Platform owner (credential) |
| X-2  | A live Showrunner session (`SHOWRUNNER_STORAGE_STATE` / `SHOWRUNNER_COOKIE_HEADER`) for live sync.          | Operator |
| X-3  | RIC upload credentials before `media_master_publish` can leave `registry_roundtrip_missing`.                | Operator |

## Explicitly accepted design limits

- `media_authority_*` tools fail closed when the platform adapter is unbound.
- `showrunner_splitsheet_compute` / `showrunner_one_click_package` stay locked
  until a Showrunner identity is injected.
- Finalize and the MCP stop at `handoff_ready`; the Showrunner save/upload calls
  are external by design.

## Round 3 adversarial re-audit — dispositions

Round 3 deliberately tried to break every Round-2 fix. The defects it found were
fixed in a second wave; the items below are the ones that remain, each with an
explicit disposition. Nothing here is silent.

### Fixed after Round 3

| Defect | Fix |
| --- | --- |
| Rebrand containment proved on a different path than the child opened (relative manifest path, symlink swap) | `startRebrandJob` writes the canonical contained path into the manifest |
| A live multi-item rebrand reported `failed` after one item and replay spawned a second batch | the failed branch keeps `running` until all items are accounted for |
| Artifact route hashed then re-opened the file (same-path replacement wins the TOCTOU) | one fd for stat + hash + stream; evidence `compilationId` must match the request |
| Finalize self-attested the rendered artifact and did not re-check sources after render | post-render artifact re-hash + source re-hash; refuses before writing evidence |
| `latest` advertised wheels with a malformed digest or wrong length | digest-shape, byteLength and size checks; contained record path |
| Generic drafts endpoint accepted schema case/zero-width aliases and could brick a project | normalized prefix refusal |
| MCP and HTTP resolved different ffmpeg/font env inputs; timeout regressed to 10 min | one env helper for both transports; proportional bounded timeout |
| `measurementSource: 'probed'` could be minted with no probe | probed now requires matching `probeEvidence`; MCP wire never exposes it |
| Cancelled/unknown/unpriced terminal jobs left reservations reserved and spend unrecorded | every terminal path settles: reconcile when priceable, else release + classified finding |
| Quality 422 was read as service-unavailable by the binding client | 422 envelope maps to `media_quality_failed`; 503 stays unavailable |
| Assets `/health` was green without the broker secret | broker secret is part of the health probe |
| Reference authority covered submitted bytes, custody stored normalised bytes | normalize → hash → authorize → persist the same bytes |
| Review queue returned other tenants' jobs when unfiltered | tenant-scoped join when no project filter |
| Import retry after a crash refused forever | resumable when existing artifact bytes match the bundle |
| Boundary served `.npmrc`/`.netrc`/`.aws`/`.ssh` inside a root | credential files and directories are denied |
| Review flow showed "Quality check · Passed" and allowed approval with failing QC rows | one `allQcChecksPassed` gate for badges and approval |
| Downloads panel added raw radii and the gate re-pinned it upward | tokens used; per-class pin lowered |
| "Download Approved" claimed a transfer that does not exist | "Queue Approved" + preview-only note; toast only when rows were added |
| FinalReview headline said "blocked" for pending, with an empty requirement | status-specific headline and default requirement |
| Token ratchet compared only per-file totals | per-debt-class ratchet |

### Accepted design limits (not defects)

| Item | Why it stands |
| --- | --- |
| Replacing an audio track by removing its id and adding a new one | A new track id is visibly new content and requires a new draft revision; finalize refuses a review that is not bound to the current revision. Same-id substitution and path repointing are refused. |
| MCP render accepts only configured source roots; the local HTTP finalize also accepts artifact/static/upload/tmp roots | The HTTP set is required by the local workflow; the narrower MCP set is the stricter boundary. Byte parity holds for any plan both transports accept, and both now share the same ffmpeg/font env contract. |
| MCP render port is built once at startup, so it takes the 3.6 s-million-ms ceiling rather than a per-plan proportional timeout | Safe (ceiling), not optimal. Per-plan construction would need a render-port factory. |
| `/api/compilation/render` still resolves options without plan duration and without the env font/ffmpeg helper | Values are identical today; wiring it through the same helper is a follow-up (P2). |
| MCP verifies the packaged bold font digest; HTTP relies on the shared resolver | Under a custom env font the two could differ. Recorded as P2 byte-parity risk. |
| `approval` on a broadcast receipt binds a declared signer name and a format-valid `signedAt`, not a cryptographic signature | The receipt states `measurementSource` and limits claims to `declared-signer-name`; real signature verification is an external trust-plane gate. |

### Remaining P2 (not blocking this PR)

- Bounded JSON bodies: `local/outbox`, `local/outbox/[id]`, `local/outbox/claim`,
  `local/recovery`, `local/generations/[id]/reviews`,
  `local/generations/[id]/revisions`, `local/intake/batch` (JSON form) and
  `projects` POST still read an unbounded body. The bound reader exists; these
  routes need to adopt it.
- `local/reviews` job rows that predate their project row are not returned by the
  tenant-scoped queue (a project row is required to prove the tenant).
- The local SQLite ladder stops at v10; cost overage is D1-only by design and is
  documented as such.

## Reproduce this verdict

```bash
pnpm run lint && pnpm run check
pnpm run test:unit            # 92 files / 653 tests
pnpm run test:worker          # 8 files / 62 tests
pnpm run test:desktop         # 31 passed
pnpm run test:e2e             # 70 passed / 2 skipped
pnpm run build
node scripts/design-token-gate.mjs   # 338 pinned / 338 measured
node scripts/license-gate.mjs        # 522 tracked / 0 uncovered
node scripts/secret-scan.mjs         # PASS
pnpm run docs:links && pnpm run test:fleet-conformance
pnpm run config:verify               # PASS static; prod blocked
node scripts/config-verify.mjs --env prod   # exit 3 (provisioning gate)
```
