<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Roadmap — Showrunner session + environment selection (release 1, 2026-11-14)

Tracks the initiative researched and board-reviewed on 2026-11-14.
Research + evidence: `showrunner-auth-env-research-2026-11-14.md`.
Prior roadmap: `studio-roadmap-2026-11-14.md`.

## Loose ends — closed in this wave

| Item | Status |
| --- | --- |
| Bounded JSON bodies on outbox, recovery, generation reviews/revisions, intake batch/source, projects POST | Landed (9 routes, classified 413, tests) |
| `/api/compilation/render` uses the shared env + plan-duration helper | Landed |
| MCP shared render port gets a per-plan timeout | Landed |
| Packaged font verification shared by HTTP/MCP | Landed |
| Legacy review rows without a project row | Accepted (documented: tenant proof requires the parent project) |
| Local SQLite ladder stops at v10 | Accepted by design (cost overage is D1-only) |

## Release 1 — definition

**Operator promise:** *Pick Dev or Prod, sign in as yourself, and work the Showrunner this
studio is bound to — its queue, roster and playlists read live in your own account. Your
projects and footage never move.*

**This build opens one Showrunner per environment.** The OCME catalog lists the others,
but they carry no reachable address from this deployment; they render `unreachable`, never
`Not checked` and never a fake session.

### In scope

1. Studio SDK 1.10.0 (JWKS verification) + forged-cookie fail-closed test.
2. One typed deployment-environment module; per-request Sentinel config; SSR env badge.
3. Sentinel magic-link login (`/api/auth/*`, `/auth`, `/auth/magic`, `/auth/verify`).
4. Scoped gate: only the remote/Command surface and binding-backed routes require auth +
   selection; the local-first stations keep working exactly as today.
5. Environment switcher (Dev/Prod) with session invalidation, two-step confirm, honest
   boundary copy; `local` renders a LOCAL badge and no switcher.
6. Showrunner catalog with provenance: `unreachable | listed | member | none | owner`.
7. Bound-Showrunner binding via a new tenant endpoint, `showrunner-session-binding/1`.
8. Live reads with the caller's bearer (content, assignments, team roster, playlists).
9. Writes disabled with `write_path_not_open`; no cookie fallback in cloud; cookie relay
   remains local/automation-only and labelled.
10. Tests: unit (env, forged cookie, cross-env key separation, catalog/binding contract,
    live client), Playwright state matrix against a stub remote plane, axe/focus.

### Non-goals (explicit)

- Showrunner writes: playlist create/fork/approve, branding, team changes, publish,
  assign, ingest/upload, split sheets.
- Cross-environment studio data plane (`cross_env_dataplane_refused` stays hard).
- Audience-bound tokens / DPoP (replay residual documented, not fixed).
- Reaching Showrunners other than the deployment's bound one.

### Repos and order

| # | Repo | Work | Independently deployable |
| --- | --- | --- | --- |
| 1 | `nexartis-wire-contracts` | `showrunner-session-binding/1` package: types, fail-closed parser, status-code contract | yes |
| 2 | `musicvideoshow-ai` (tenant) | `GET /api/session-binding`: bearer → Sentinel `validateToken` → `resolveTeamMember`; 401/200/429; no-store; tests | yes (additive) |
| 3 | `musicvideoshow-media-studio` | SDK 1.10.0 + env module + auth mount + scoped gate | yes |
| 4 | `musicvideoshow-media-studio` | catalog + binding proxy + selection + live bearer + command gate | yes |
| 5 | `musicvideoshow-media-studio` | badge + switcher + picker + copy + tests | yes |
| 6 | both | integration, deploy-dev readback, headed login | post-deploy |

Studio-first is safe: a missing receiver is `showrunner_binding_unavailable`, catalog rows
stay `listed`, no writes exist.

## Decisions of record

| Decision | Choice |
| --- | --- |
| Auth transport | A′: caller's Sentinel bearer; tenant validates server-side (`/auth/validate`) |
| Environment axis | remote plane only (identity, catalog, tenant); studio data stays deployment-bound |
| Environment values | `local | feature | dev | prod`; `feature` maps to the dev remote plane; badge shows DEV/PROD/LOCAL |
| Picker shape | modal gate from the chrome badge, opened on Command/remote surface; never a route, never app-wide |
| Catalog | global OCME catalog; only the bound showrunner is reachable; probe on selection |
| Membership proof | tenant `/api/session-binding`; non-member is `membershipStatus:'none'`, never a binding |
| Env switch | clears session + selection + caches, then re-auth; dev→prod two-step confirm; prod→dev one click |
| Identity provenance | `locals.authSource ∈ {bearer, session-cookie, test}`; binding routes accept a **JWKS-verified bearer or verified session cookie** (the handle verifies both); `test` only on the local synthetic path |

## Acceptance (release)

| # | Outcome | Measure |
| --- | --- | --- |
| S1 | Local-first work untouched | `ENVIRONMENT=local`, signed out: Compilation, Intake, Branding, Review, Clip Studio each load and complete one local action; `/api/health` 200 |
| S2 | Sign-in completes and persists | magic link → badge `Dev · <email>` in ≤2 min; reload persists; expiry is a named banner, never a bare 401 |
| S3 | Selection produces a real live read | Command shows the bound showrunner's submission count with `checkedAt`, equal to the tenant API total; 0 rows is an explicit empty state, never preview |
| S4 | Provenance never overclaims | every row renders one of `unreachable / listed / member <time> / none / owner`; `ownerFallback` never renders as member; probe failures never become "not a member" |
| S5 | Writes closed, envs separated | every write disabled with `write_path_not_open`; a Command drive issues zero mutating tenant requests; a dev-issued token is refused by the prod receiver |

## Gates and external acts

| Gate | Owner | Effect |
| --- | --- | --- |
| Sentinel approval of `studio-dev.musicvideoshow.ai` / `studio.musicvideoshow.ai` as `email_endpoint` origins | Provider | login 400 `EMAIL_ENDPOINT_UNAPPROVED` until done |
| Distinct prod D1 + migrations | Operator | prod **promotion** blocked; release 1 needs no prod studio data |
| Headed magic-link login on dev and prod | Operator | post-deploy QA rows only |
| Tenant `SITE_OWNER_EMAIL` availability | Operator | owner-fallback provenance only |

## Risk register

| Risk | Mitigation |
| --- | --- |
| Identity token is not audience-bound (`aud=nexartis`) | Documented replay residual; per-env JWKS separation; writes disabled in release 1 |
| Dev/prod share signing keys | `cross_env_jwks_collision` static gate + dev-token-at-prod-receiver test |
| Env cookie tampering | httpOnly, server-side enum validation, no client-supplied URL ever fetched |
| Legacy `SHOWRUNNER_COOKIE_HEADER` reaches cloud | Asserted absent in dev/prod; hardcoded prod origin deleted |
| Journal drift from concurrent lanes | Disjoint file ownership per wave; one integration gate |

## P0 found outside this release (named, not fixed here)

- `showrunner-link/src/hooks.server.ts` decodes its session cookie **without signature
  verification**; a forged cookie can reach its admin/team gate and the
  `SITE_OWNER_EMAIL` bypass. Fix: move the cookie path onto the SDK 1.10 handle in that
  repo, with the forged-cookie test. Tracked here because it is the same auth class and
  must not be lost.


## Landed (this wave)

| Piece | Evidence |
| --- | --- |
| `showrunner-session-binding/1` contract package | `nexartis-wire-contracts/packages/showrunner-session-binding` — 64 tests |
| Tenant receiver `GET /api/session-binding` | `musicvideoshow-ai/src/routes/api/session-binding` — 9 tests (active / owner / none / 401 / cookie-only refusal / 429 / no-store) |
| Studio SDK 1.10.0 + JWKS | forged-cookie fail-closed test (tamper, foreign key same kid, alg:none, HS256, truncated, opaque); two-key cross-env test |
| Deployment-env module | one typed registry; dev/feature → dev plane; prod → prod; local never resolves a remote; dev-loopback transport allowance is `import.meta.env.DEV` only |
| Auth mount | `/api/auth/*`, `/auth`, `/auth/magic`, `/auth/verify`, `/auth/verified`; no app-wide gate; local-first stations unchanged |
| Catalog + binding + selection | `GET /api/showrunners`, `GET /api/showrunner/binding`, `POST /api/showrunner/select`, `POST /api/studio-env`; provenance `member / none / owner / listed / unreachable` |
| Live reads | caller bearer in cloud; cookie relay local/automation only; writes return `write_path_not_open` |
| Operator surface | environment badge (SSR) + switcher + showrunner picker + sign-in panel; AA tokens; axe on dialogs |
| Three-plane harness | `playwright.auth.config.ts` + loopback stub; 37 passed / 11 skipped (local has no remote plane) |

Measured on the final tree: unit **101 files / 810**, auth e2e **37 / 11 skipped**, default e2e
**70 / 2 skipped**, worker **62**, desktop **31**, lint 0, check 0/0, build pass, tokens
**338/338 across 77 files**, license **541/0**, secrets PASS, docs PASS, fleet PASS,
`config:verify` static PASS with prod still blocked by `d1_database_id_shared`.

## Still open after this wave

| Item | Severity | Owner |
| --- | --- | --- |
| `showrunner-link` session cookie is decoded without signature verification | **P0** | fleet — move its cookie path onto the SDK 1.10 handle + forged-cookie test |
| Sentinel `email_endpoint` approval for `studio-dev` / `studio` hosts | gate | provider |
| Distinct prod D1 + migrations | gate | operator |
| Headed magic-link + real dev/prod membership + JWKS rotation drills | QA | operator |
| Showrunner writes (playlist/branding/team/publish/upload) | non-goal | next release |
