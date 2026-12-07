<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Media Studio API surface (current state)

Status: current at the `feat/media-studio-refactor-train` working tree,
2026-11-14. This page lists every HTTP route under `src/routes/api/**` with its
purpose and guard. It is the server surface only; the MCP tool list and its UI
parity table live in the runbook, not here.

## Guard vocabulary

| Guard         | Meaning                                                                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **public**    | No guard. Read-only and safe to expose.                                                                                                                                                                |
| **local**     | `requireLocalControlPlane` — runtime is `local`, the request host is loopback, the caller is the authenticated `local-sidecar-operator`, a trusted tenant is present, and the SQLite adapter is bound. |
| **sentinel**  | `requireSentinelActor` — an authenticated Sentinel actor is required; failures map through `platformGuardResponse`.                                                                                    |
| **authority** | `authorizeResolvedPlatformAction` — an authority decision is resolved for the named action and risk classes before the effect runs.                                                                    |
| **project**   | `authorizeStudioProject` / `resolveStudioProjectAccess` — the actor must have a role on the project.                                                                                                   |

Every mutating loopback request also passes the origin/CSRF check in
`src/hooks.server.ts` (`Origin`, `Sec-Fetch-Site`, and the
`MEDIA_STUDIO_WEBVIEW_ORIGINS` allowlist) before any route guard runs.

## Refusal envelope and body caps (wave 3b)

Routes marked **†** return the canonical refusal envelope
`{ok:false,error,error_class,message}` for every refusal, built by
`src/lib/server/api-response.ts` (`refusalBody`). They also read JSON request
bodies through `readBoundedJson` with `MAX_LOCAL_JSON_BYTES` (2 MB) before any
schema parse, so an oversized body is a classified 413 rather than an
unbounded allocation. The stream route's `416` is a range response with no JSON
body by HTTP design. Pre-existing `/api/branding/*` routes still return their
legacy shapes and are deliberately not covered by this claim.

## Studio agent and approvals

| Route                      | Methods | Purpose                                                                                 | Guard                                  |
| -------------------------- | ------- | --------------------------------------------------------------------------------------- | -------------------------------------- |
| `/api/agent/chat` **†**    | POST    | Co-pilot reply with a receipt id. Body is bounded, then zod-validated.                  | local                                  |
| `/api/approvals`           | POST    | Record an approval decision (local or cloud) and emit the receipt.                      | local + sentinel + authority + project |
| `/api/assets/capabilities` | POST    | Sign a short-lived, single-object asset capability for a provider or collaborator read. | sentinel + authority + project         |

## Branding

| Route                     | Methods   | Purpose                                                                                | Guard |
| ------------------------- | --------- | -------------------------------------------------------------------------------------- | ----- |
| `/api/branding/review`    | GET, PUT  | List incoming labels; save a curator correction against the review revision.           | local |
| `/api/branding/validate`  | POST      | Validate one or all labels through SIGNAL.                                             | local |
| `/api/branding/research`  | POST      | Create a SIGNAL research topic for an unlabelled creator (`confirm` required).         | local |
| `/api/branding/rebrand`   | GET, POST | Start the approved-label re-brand job; the request key replays instead of duplicating. | local |
| `/api/branding/jobs/[id]` | GET       | Read one re-brand job (progress, results, log tail).                                   | local |

## Compilation

| Route                                                     | Methods   | Purpose                                                                                                              | Guard |
| --------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------- | ----- |
| `/api/local/compilations` **†**                           | GET, PUT  | List/get/save a compilation draft. `expectedRevision: 0` creates a draft on first save. Unsafe ids are a 400.          | local |
| `/api/local/drafts` **†**                                 | GET, PUT  | Read the latest immutable spec, or append under an expected-revision fence; a stale revision is a 409 `studio_draft_revision_conflict`. | local |
| `/api/compilation/render` **†**                           | POST, GET | Render the draft through the native adapter; returns `artifactUri`, never a host path.                                 | local |
| `/api/compilation/finalize` **†**                         | POST      | Re-hash sources, write `final-wheel.json` and `showrunner-playlist-handoff.json` atomically.                           | local |
| `/api/compilation/final-wheel/latest` **†**               | GET       | Whitelisted projection of the latest wheel evidence for the Home card.                                                 | local |
| `/api/compilation/final-wheel/artifact` **†**             | GET       | Stream the final-wheel MP4 named by `final-wheel.json`, contained against the artifact root.                           | local |
| `/api/compilation/stream` **†**                           | GET       | RFC 9110 range-capable stream of contained media for preview players.                                                  | local |

## Generation, intake, review

| Route                                   | Methods     | Purpose                                                                                         | Guard                                  |
| --------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------- | -------------------------------------- |
| `/api/generations`                      | GET, POST   | Create/list fixture generation jobs; a retried immutable spec resolves to the same job id.      | local + sentinel + authority + project |
| `/api/generations/[id]`                 | GET, DELETE | Read or cancel one generation job.                                                              | local + sentinel + authority + project |
| `/api/generations/recovery`             | POST        | Recover a job from an ambiguous or interrupted state.                                           | local + sentinel + authority + project |
| `/api/local/intake/source`              | POST        | Admit a source file by path after custody checks; authority is resolved before disk is touched. | local + authority                      |
| `/api/local/intake/source/stream`       | POST        | Admit a source file from a request body stream into content-addressed custody; the declared filename + length + SHA-256 are authorized before custody. | local + authority                      |
| `/api/local/intake/batch`               | POST        | Admit 1–100 fixture jobs with a replay-safe batch receipt.                                      | local + authority                      |
| `/api/local/generations/[id]/reviews`   | GET, POST   | Read and append candidate review events (needs-work / use-source / deferred / approve).         | local + sentinel + authority           |
| `/api/local/generations/[id]/revisions` | POST        | Create a successor revision from a needs-work event.                                            | local + sentinel + authority           |
| `/api/local/reviews`                    | GET         | Review-queue projection across durable candidates.                                              | local                                  |
| `/api/local/media/[jobId]/[role]`       | GET         | Read a contained custodied media object.                                                        | local + sentinel                       |

## Durable outbox and recovery

| Route                     | Methods   | Purpose                                 | Guard |
| ------------------------- | --------- | --------------------------------------- | ----- |
| `/api/local/outbox`       | GET, POST | List and append durable outbox entries. | local |
| `/api/local/outbox/[id]`  | PATCH     | Transition one outbox entry.            | local |
| `/api/local/outbox/claim` | POST      | CAS-claim the next outbox entry.        | local |
| `/api/local/recovery`     | POST      | Run control-plane recovery.             | local |

## Project bundles and collaboration

| Route                                               | Methods   | Purpose                                                                      | Guard              |
| --------------------------------------------------- | --------- | ---------------------------------------------------------------------------- | ------------------ |
| `/api/local/projects/export/[projectId]`            | GET       | Export a versioned project bundle with per-media digests.                    | local              |
| `/api/local/projects/import`                        | POST      | Validate and import a project bundle (staged media, one SQLite transaction). | local              |
| `/api/projects`                                     | GET, POST | Resolve project access or create a D1-backed project.                        | sentinel + project |
| `/api/projects/[projectId]/references`              | GET, POST | List or attach reference assets.                                             | sentinel + project |
| `/api/projects/[projectId]/references/[assetId]`    | GET       | Read one reference asset.                                                    | sentinel + project |
| `/api/projects/[projectId]/references/capabilities` | POST      | Mint a reference capability.                                                 | sentinel + project |
| `/api/projects/[projectId]/linked-clips`            | POST      | Link clips to a project (tenant-scoped).                                     | sentinel           |
| `/api/projects/[projectId]/share`                   | POST      | Create a project-share invitation (tenant-scoped).                           | sentinel           |
| `/api/projects/[projectId]/share/accept`            | POST      | Accept a project-share invitation (tenant-scoped).                           | sentinel           |
| `/api/kraken/token`                                 | GET       | Mint a Kraken collaboration token and room id for a project.                 | sentinel + project |

## Registration, Showrunner, HLS, health

| Route                     | Methods   | Purpose                                                                                      | Guard                                  |
| ------------------------- | --------- | -------------------------------------------------------------------------------------------- | -------------------------------------- |
| `/api/register`           | POST      | Register an approved master through the RIC/Gateway seam (identifiers are server-managed).   | local + sentinel + authority + project |
| `/api/showrunner/command` | GET       | Read the live Showrunner command mirror; a preview fallback is reported as `ok:false`.       | local                                  |
| `/api/canaries/hls`       | GET, POST | Dispatch and read the disabled-by-default HLS downstream canary.                             | local + sentinel + authority           |
| `/api/health`             | GET       | Service, source version, and an honest encoder-capability probe (`unknown` when unprovable). | public                                 |

`src/routes/api/generations/fixture-store.ts` is a shared helper module, not a
route.

## Residual gaps

G7 (streamed intake skipped the platform authority decision) is **resolved**:
all three intake routes now authorize `media-studio.ingest-source` before
custody, and a denied decision writes zero bytes in the route test. The
remaining gaps — UI draft creation (G1), caller-declared broadcast receipts
(G3), the unresolvable `media-studio://` artifact URIs (G5), and the
unprovisioned production D1 (G6) — are tracked with severity and owner in
`docs/delivery/studio-independent-audit-2026-11-14.md`.
