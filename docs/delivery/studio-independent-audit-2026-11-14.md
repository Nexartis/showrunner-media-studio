<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Media Studio independent audit — 2026-11-14

Scope: the `feat/media-studio-refactor-train` working tree (open PR
[#44](https://github.com/Nexartis/musicvideoshow-media-studio/pull/44) → `dev`).
Method: an independent 6-lane audit in three rounds. Every claim below was
re-derived from the tree, not from the prior records. Anything not re-run in
this wave is marked as such.

## Method

**Round 1 — reproduce.** Each lane read the owning source, then reproduced its
class with a failing test or a measured command. No fix was written from an
error string or a prior document.

**Round 2 — fix with red/green.** Every fix carried a regression test or a
measured before/after. A fix that could not be proven was recorded, not landed.

**Round 3 — adversarial re-audit on the integrated tree.** The six lanes were
re-read together: route↔MCP twin behaviour, export/import symmetry, doc claims
against code, and every count re-measured. This round is where the doc and
config drift below was found (it is not a product defect, but it is a false
claim class all the same).

## Lanes

| Lane                    | Scope                                                                                  | Primary evidence                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| L1 Persistence & export | local SQLite schema, outbox aggregate type, project bundle export/import               | `src/lib/server/local-sqlite/schema.ts`, `project-bundle.ts`, `node-project-bundle.ts`                                       |
| L2 Compilation & render | drafts, finalize, render plan, stream ranges, true peak                                | `src/lib/server/compilation-drafts.ts`, `src/routes/api/compilation/**`, `src/lib/media/compilation.ts`                      |
| L3 MCP control plane    | finalize persistence, artifact identity, tool parity                                   | `mcp/media-studio.ts`, `mcp/protocol.ts`, `src/lib/compilation/final-wheel-artifacts.ts`                                     |
| L4 Operator UI          | intake upload, palette, hotkeys, downloads/splits/settings copy                        | `src/lib/components/studio/**`                                                                                               |
| L5 Desktop host         | health probe, launchpad reload, single instance, shutdown                              | `desktop/src/server.ts`, `desktop/main.ts`                                                                                   |
| L6 Security & config    | CSRF/origin, intake classification, budget reconciliation, D1 isolation, docs accuracy | `src/hooks.server.ts`, `src/lib/server/local-request-guard.ts`, `workers/generation/ledger.ts`, `wrangler*.jsonc`, `docs/**` |

## Verified findings

Severity is about effect, not effort. P0 = integrity loss or a core loop that
cannot produce evidence; P1 = a workflow that is broken or can mislead; P2 =
honesty/ergonomics drift.

### P0

| ID   | Finding                                                                                                                                                                                                            | Fixed in this wave                                                                                    | Anchor                                                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| P0-1 | Finalize did not re-hash the draft's sources, so an approval could bind media that had changed on disk after the draft was saved.                                                                                  | Yes — `SourceVerdict` + `finalization_source_digest_mismatch`; the MCP twin asserts the same digests. | `src/routes/api/compilation/finalize/+server.ts:30-70`; `mcp/media-studio.ts:467-481`                                                      |
| P0-2 | The two finalize transports disagreed: each hashed a different preimage, so the same draft revision produced two different `compilationId` values (both truncated to 32 hex characters), and the MCP path did not persist the final-wheel/handoff evidence. | Yes — one `deriveCompilationId` and one `writeFinalWheelArtifacts` writer serve both transports.      | `mcp/media-studio.ts:482-511`; `src/routes/api/compilation/finalize/+server.ts:190-235`; `src/lib/compilation/final-wheel-artifacts.ts:74` |
| P0-3 | Exported outbox rows carried the historical `aggregate_type = 'studio-project'` while import/read expected `project`, so a restored bundle could silently miss outbox evidence.                                    | Yes — the store canonicalizes to `project` and local schema v10 migrates existing rows.               | `src/lib/server/local-sqlite/schema.ts:517-528`; `node-project-bundle.ts:32`; `project-bundle.ts:173`                                      |

### P1

| ID   | Finding                                                                                                                              | Fixed in this wave                                                                                                                                                 | Anchor                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| P1-1 | No server path could create a compilation draft: `expectedRevision: 0` was rejected, so a draft could only be opened, never created. | Yes — `createAtRevisionZero` creates the project idempotently and appends revision 1; an existing draft refuses instead of overwriting.                            | `src/lib/server/compilation-drafts.ts:95-150`; `src/routes/api/local/compilations/+server.ts:29-30`                    |
| P1-2 | The render route accepted a loosely-shaped plan, so a missing or malformed field reached the renderer.                               | Yes — the plan is parsed against the `aimvs` schema and refuses `invalid_render_plan` with a 400.                                                                  | `src/routes/api/compilation/render/+server.ts:71,94`; `src/lib/media/compilation.ts:177`                               |
| P1-3 | True peak was absent from the render plan, so the mastering target could not be applied by the native renderer.                      | Yes — `truePeakDbtp` flows from the saved review into the plan and into the loudnorm filter, bounded −6..0 dBTP.                                                   | `src/lib/compilation/final-review.ts:366`; `mcp/native-compilation-render.ts:146-150,253-258`                          |
| P1-4 | The stream route mishandled RFC 9110 ranges (suffix ranges, unsatisfiable ranges, multi-range).                                      | Yes — `bytes=-N` is the last N, a zero suffix is unsatisfiable, multi-range is ignored, and a partial body returns 206.                                            | `src/routes/api/compilation/stream/+server.ts:106-148`                                                                 |
| P1-5 | Intake upload existed in the UI but was not wired to the stream custody route, so the operator could not admit a file.               | Yes — the dialog streams the selected file with `x-source-file-name` / `x-source-sha256` and shows custody evidence; metadata stays declared.                      | `src/lib/components/studio/ShowrunnerWorkspace.svelte:380-460`; `src/routes/api/local/intake/source/stream/+server.ts` |
| P1-6 | A mutating loopback request with neither `Origin` nor `Sec-Fetch-Site` was treated as safe.                                          | Yes — it is refused; a configured webview origin must match exactly, and a prefix match is never accepted.                                                         | `src/hooks.server.ts:108-138`                                                                                          |
| P1-7 | Budget reconciliation could apply partially, drop incurred spend on overage, and release a reservation without the matching daily decrement. | Yes — reconcile always records incurred spend (with a receipted `generation_cost_overage` finding), every release/reconcile statement is gated on one atomic marker, and new admissions enforce `reserved + actual + requested <= ceiling`. | `workers/generation/ledger.ts:505-640`; `src/lib/server/generation/cloud-admission.ts:585-630`; `migrations/0011_generation_cost_overage.sql` |
| P1-8 | The desktop launchpad reloaded on its own 200 instead of on real Studio readiness, producing a reload loop.                          | Yes — readiness is a proxied probe of the Studio origin, and the launchpad reloads only when ready.                                                                | `desktop/src/server.ts:444-453,651`                                                                                    |
| P1-9 | The desktop host had no single-instance lock and no shutdown path.                                                                   | Yes — an instance lock with stale-pid reclaim, plus SIGINT/SIGTERM shutdown.                                                                                       | `desktop/src/server.ts:204-240`; `desktop/main.ts:96-120`                                                              |

### P2

| ID   | Finding                                                                                                 | Fixed in this wave                                                                                                                          | Anchor                                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P2-1 | Palette selection performed a full document reload.                                                     | Yes — selection navigates in the SPA and the boot sentinel stays untouched.                                                                 | `src/lib/components/studio/ShowrunnerMediaStudio.svelte:498-506,338-341`                                                                                                 |
| P2-2 | macOS station hotkeys matched `event.key`, which Option+digit rewrites to `¡™£…`.                       | Yes — station switching reads the physical `event.code`.                                                                                    | `src/lib/components/studio/ShowrunnerMediaStudio.svelte:324-332`                                                                                                         |
| P2-3 | Downloads, split sheets and status copy implied transfers, payouts or live readiness that do not exist. | Yes — Downloads is labelled a preview queue with no transfer; split sheets state no payout/playout routing and no minting.                  | `src/lib/components/studio/showrunner-workspace/showrunner-downloads-panel.svelte:16-28`; `showrunner-splitsheets-panel.svelte:29-31`; `showrunner-kpi-strip.svelte:103` |
| P2-4 | Settings claimed native macOS integrations and saved state that were never applied.                     | Yes — the five toggles are unchecked, disabled and `aria-describedby`-linked to an explicit unavailable note; "saved" requires a read-back. | `src/lib/components/studio/ShowrunnerSettings.svelte:248-350`                                                                                                            |
| P2-5 | Intake failures surfaced as bare errors instead of classified refusals.                                 | Yes — `source_media_*` and filesystem errors map to classified 4xx responses.                                                               | `src/lib/server/local-request-guard.ts:103-130`; `source/stream/+server.ts:60-90`                                                                                        |
| P2-6 | Review events were absent from project bundles, so a restored project lost its review lineage.          | Yes — `fixture_review_events` are exported and re-inserted.                                                                                 | `src/lib/server/local-sqlite/node-project-bundle.ts:78,276,362`; `project-bundle.ts:160-195`                                                                             |

## Configuration fix in this wave

`wrangler.jsonc` binds `local`, `dev` and `prod` to the **same**
`database_id` (`b8199e5e-d60f-4042-bdca-1156c91f66c8`) while naming three
different databases. Provisioning was not attempted and no id was invented.

- `scripts/config-verify.mjs` parses every `wrangler*.jsonc` with a JSONC
  scanner, permits the `local`/`dev` pair to share, and refuses a `prod` id
  that collides with any `local`/`dev` id, class **`d1_database_id_shared`**.
- It also refuses a `release-manifest.json` that omits a declared Worker (the
  quality Worker was missing) or that disagrees with the `package.json` name
  without a recorded `package_name`.
- `pnpm run config:verify` is the static form and runs first in
  `validate:foundation`. `pnpm run config:verify:deploy` is a **manual
  pre-prod gate** — no deploy script in this repository invokes it, so it must
  be run and pass before any production deploy.

### Remediation (documented, not executed)

```bash
# 1. Provision a distinct production database (owner credential required).
#    If a database with this name already exists, read its id with
#    `pnpm exec wrangler d1 list` instead of creating a duplicate.
pnpm exec wrangler d1 create musicvideoshow-media-studio-prod-db

# 2. Put the returned id in wrangler.jsonc:
#    env.prod.d1_databases[0].database_id  (keep database_name as-is)

# 3. Apply the production migrations with the prod config.
pnpm exec wrangler d1 migrations apply STUDIO_DB --config wrangler.jsonc --env prod --remote

# 4. Prove the guard passes before any deploy.
node scripts/config-verify.mjs --env prod   # expect exit 0
```

Until step 4 is green, **production deployment is blocked**.

## Measured baseline (final tree)

| Command                                     | Result                                                                                              |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `pnpm run check`                            | pass — `svelte-check` 0 errors / 0 warnings; worker `tsc --noEmit` clean                            |
| `pnpm run lint`                             | pass — no findings                                                                                  |
| `node scripts/config-verify.mjs --static`   | exit 0, `PASS (static)`; reports `PROD DEPLOY BLOCKED: d1_database_id_shared`                       |
| `node scripts/config-verify.mjs --env prod` | exit 3, `FAIL (d1_database_id_shared)`                                                              |
| `node scripts/license-gate.mjs`             | OK — tracked=522, uncovered=0                                                                       |
| `node scripts/design-token-gate.mjs`        | clean — 0 raw hex across 70 Svelte files; boot-splash 0 drift                                       |
| `node scripts/secret-scan.mjs`              | PASS — 537 candidate files                                                                          |
| `node scripts/docs-link-check.mjs`          | PASS — every relative link in the touched docs resolves                                             |
| `pnpm run test:unit`                        | 87 files / 568 tests passed                                                                         |
| `pnpm run test:mcp`                         | 30/30 passed (35 registered tools)                                                                  |
| `pnpm run test:worker`                      | 8 files / 46 tests passed                                                                           |
| `pnpm run test:desktop`                     | 28 passed / 0 failed                                                                                |
| `pnpm run test:e2e`                         | 64 passed / 2 skipped / 0 failed (desktop + mobile Chromium)                                        |
| `pnpm run build`                            | pass                                                                                                |
| `pnpm run test:fleet-conformance`           | PASS                                                                                                |
| `pnpm run validate:foundation`              | PASS (config → lint → check → tokens → unit → desktop → build → fleet)                              |

The two skipped e2e cases are the real-draft branch that requires operator
intake data; every rendered-flow, navigation, intake, finalize, home, a11y and
fixture assertion ran.

## Production flow verified on the final tree

| Step | Operator control | Backend | Status |
| ---- | ---------------- | ------- | ------ |
| Intake | file picker in the Intake station (SHA-256 computed in-browser) | authority → streamed custody → incoming-root link | OK |
| Label Review | validate / approve / rebrand | `/api/branding/*` with research gate + atomic CAS | OK |
| Compilation | open, edit, save, final review | `/api/local/compilations` with revision fence | OK (create-on-0 server-only; G1) |
| Final sign-off | two roles, holds, loudness, true peak | saved review + readiness blockers | OK |
| Wheel | finalize | digest-verified sources → native render → `final-wheel.json` + handoff | OK |
| Retrieval | Open/Download on Home and Final Review | `/api/compilation/final-wheel/artifact` (contained, symlink-aware) | OK |
| Handoff | copy playlist handoff | external Showrunner session (named) | OK by design |

## RESIDUAL GAPS

Each gap is real and open. None is hidden behind a doc claim.

| ID  | Gap                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Severity            | Owner / next action                                                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | No UI source picker creates a compilation draft from intake. The server supports `expectedRevision: 0`; the UI opens existing drafts and explains the batch/MCP path in its empty state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **P1**              | Studio UI. Add a "create draft from selected custody sources" flow that posts `expectedRevision: 0`, then re-use the existing revision fence. Until then: batch script or `media_compilation_draft_save`. |
| G2  | MCP tools locked by design and tools with no UI counterpart. Locked: `media_review_status`, `media_receipt_get` (platform adapter unbound); `media_compilation_finalize` / `media_compilation_render` (need a render port, i.e. a configured intake root); `showrunner_splitsheet_compute` / `showrunner_one_click_package` (Showrunner identity not injected); `media_master_publish` is refused by design (`registry_roundtrip_missing`). Agent-only, no direct UI action: `media_project_create`, `media_asset_create`, `media_asset_analyze`, `c2pa_manifest_build`, `mert_audio_fingerprint_extract`, `media_broadcast_inspect`, `showrunner_content_list`, `showrunner_download_batch`, `showrunner_team_manage`. | **P2**              | MCP / parity. Decide per tool: bind the authority adapter, or record it as an intentionally agent-only capability in the parity matrix. Do not add a UI stub that cannot act.                             |
| G3  | `media_broadcast_inspect` mints a receipt from **caller-declared** measurements (`integratedLufs`, `truePeakDbtp`, `signer`, `policy`, `scope`, `signedAt`). It compares them to the target limits but never measures the artifact.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | **P1**              | MCP / QC. Either probe the artifact by digest before evaluation, or require a QC evidence id and mark the receipt `measurement_source: caller`. Never present it as measured evidence.                    |
| G4  | `media_asset_analyze` fabricates a genre fallback: `suggestedGenre: input.expectedGenre \|\| 'Electronic'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | **P2**              | MCP. Return `unknown`/`null` when no genre is supplied; a suggested genre is not a measurement.                                                                                                           |
| G5  | MCP artifact retrieval has no resolver. `artifactUri` / `evidencePath` are emitted as `media-studio://compilations/<id>/output.mp4`, `media-studio://projects/<id>`, `media-studio://jobs/<id>`, `media-studio://assets/<id>`, and no **MCP tool** dereferences that scheme. **Partial fix:** the master wheel is now retrievable through `GET /api/compilation/final-wheel/artifact?compilationId=…` (used by Home and Final Review), but the other schemes remain opaque. | **P1** | MCP. Add one resolver tool that returns contained bytes or hash metadata for an allowed scheme, or document the URI as an opaque evidence key and stop calling it a retrievable artifact. |
| G6  | Production D1 is not provisioned. `prod` shares `dev`/`local` `b8199e5e-…`; the config guard refuses the prod deploy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | **P0 (deployment)** | Platform owner. Provision the database, set `env.prod.d1_databases[0].database_id`, apply migrations, then `node scripts/config-verify.mjs --env prod`. Commands above; none executed.                    |
| G7  | ~~Sidecar streaming intake authority order~~ — **resolved in wave 3b.** All three intake routes authorize `media-studio.ingest-source` before custody; the stream decision binds `{fileName, byteLength, sha256}` and a denied decision writes zero bytes. | **Fixed** | Evidence: `src/routes/api/local/intake/source/stream/+server.ts:69-76`; `tests/unit/source-media-stream-route.test.ts`. |

### Wave 3b status (2026-11-14)

Every row below was re-read and re-tested on the final tree.

| Item                     | Final status                                                                                                                                                                                                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G7 stream authority      | **Fixed.** All three intake routes authorize `media-studio.ingest-source` before custody; the stream path binds the decision to `{fileName, byteLength, sha256}`, the path route to `fixtureSourceSubmissionDigest`; a denied decision writes zero bytes (`tests/unit/source-media-stream-route.test.ts`).                   |
| Intake → Label Review    | **Fixed.** Custody hard-links the admitted CAS file into the incoming root under a sanitized name; the incoming root is part of the media boundary; the UI reports `brandingReady` or a named error class.                                                                                                              |
| Audio custody / true peak| **Fixed.** Audio tracks carry `sourceSha256`, are hashed on first save, are immutable by path, and are mapped into the render plan; `truePeakDbtp` defaults to −2 and flows to the loudnorm filter (`tests/unit/compilation-drafts.test.ts` audio-custody case).                                                                                                                          |
| MCP render parity        | **Fixed.** The MCP wire accepts and bounds the same mastering/aspect/dimension fields as HTTP; `mcp/media-studio.ts` forwards width/height.                                                                                                                                                                             |
| Budget overage           | **Fixed.** Incurred spend is always recorded, overage is receipted, and the cloud release claims the reservation before touching the daily budget.                                                                                                                                                                      |
| Fixture pipeline race    | **Fixed.** Queued→running is a CAS, temp names are UUID-scoped, and stale temps are cleared; the Playwright fixture path now completes in ~7 s without the `moov atom not found` failure.                                                                                                                               |
| G2 / G4                  | **Open** (locked-by-design MCP tools; asset genre fallback).                                                                                                                                                                                                                                                            |
| G3 / G5                  | **Open** (caller-declared broadcast receipts; non-wheel `media-studio://` URIs still have no resolver — the new `/api/compilation/final-wheel/artifact` route resolves the master wheel only).                                                                                                                           |
| G1 / G6                  | **Open** (no UI draft creator; production D1 not provisioned — prod deploy blocked by `d1_database_id_shared`).                                                                                                                                                                                                        |

### Related, not fixed here

- Live Showrunner sync still requires an interactive session
  (`SHOWRUNNER_STORAGE_STATE` or `SHOWRUNNER_COOKIE_HEADER`); no static-token
  bypass is accepted.
- `media_compilation_finalize` and the HTTP finalize both stop at
  `handoff_ready`; the Showrunner save/upload calls are external.
- Registry publish remains refused until a real RIC roundtrip exists.

## Docs and config changes in this wave

| Change                                                                                                                                                           | Why                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `README.md` status moved from a fixed stale SHA to PR #44 / the branch; configuration and API-surface sections added; `handoff:validate` shown with `--handoff`. | The SHA and the missing usage were both wrong.                                                                              |
| `docs/architecture/media-studio-2.0.md` status pin → PR #44 branch.                                                                                              | `origin/dev 43e65fa` was stale.                                                                                             |
| `docs/architecture/media-studio-v1.md` Vite 8.2.2 → 8.2.4.                                                                                                       | The manifest says 8.2.4.                                                                                                    |
| `docs/architecture/api-surface.md` added.                                                                                                                        | One current route/purpose/guard list.                                                                                       |
| `docs/operations/weekly-broadcast-runbook.md` rewritten.                                                                                                         | It described a transfer, a payout, a UI draft creator and commands that do not exist.                                       |
| `docs/archive/roadmap-review-board-withdrawn.md` (moved from `docs/architecture/`)                                                                               | Withdrawn: no `RoadmapReviewBoard` exists; tool count was 16, actual 35.                                                    |
| `docs/delivery/studio-monolith-decomposition-2026-11-13.md` (moved from `docs/architecture/…-roadmap.md`)                                                        | Execution record, not a plan; parent sizes and gate counts re-measured.                                                     |
| `docs/delivery/*2026-11-13*.md` superseded banners.                                                                                                              | Historical baselines were reading as current state.                                                                         |
| `release-manifest.json`                                                                                                                                          | Added the quality Worker; recorded `package_name` for the intentional service/package name difference; prod marked blocked. |
| `.env.example`                                                                                                                                                   | Added every env var read by code, with scope and default; no secret values.                                                 |
| `scripts/config-verify.mjs` + `config:verify` scripts                                                                                                            | D1 isolation guard and Worker-manifest drift guard.                                                                         |
| `docs/architecture/api-surface.md` (wave 3b)                                                                                                                     | Added `/api/local/drafts` and `/api/compilation/final-wheel/artifact`; recorded envelope and body-cap scope per route.       |
| `.env.example` (wave 3b)                                                                                                                                         | Added the remaining sidecar/desktop/distribution variables and the Worker gateway bindings, with scope/default comments.    |
| `README.md` (wave 3b)                                                                                                                                            | `config:verify:deploy` is documented as a manual pre-prod gate; no deploy script invokes it.                                |
| `pnpm run docs:links` (wave 3b)                                                                                                                                  | Relative-link check over the docs touched by this wave.                                                                     |

## Reproduce the verdict

```bash
pnpm run validate:foundation                 # config → lint → check → tokens → unit → desktop → build → fleet
pnpm run test:mcp                            # 30/30
pnpm run test:worker                         # 8 files / 46 tests
pnpm run test:e2e                            # 64 passed / 2 skipped / 0 failed
node scripts/license-gate.mjs               # 522 tracked / 0 uncovered
node scripts/secret-scan.mjs                # PASS
node scripts/config-verify.mjs --static     # PASS; reports prod deploy blocked
pnpm run docs:links                          # links in the touched docs resolve
```

The two skipped e2e cases are the real-draft branch that needs operator intake
data; the mocked-route finalize case is backed by real renderer unit tests plus
the HTTP/MCP parity test. The only remaining operator act on this PR is the
merge ceremony (`dev`). Production promotion is separately blocked until G6 is
provisioned.
