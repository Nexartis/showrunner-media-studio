<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Showrunner session + environment selection — research synthesis (2026-11-14)

Initiative: let an operator pick **dev or prod**, see the Showrunner catalog, log in,
and operate a Showrunner with a real authenticated session.
Method: 4-lane round 1, 4-lane round 2 on the corpus; two board-review rounds
(architecture/security/UX, then product/testability/ops) before the plan.

## Round 1 — what exists

| Area | Finding | Evidence |
| --- | --- | --- |
| Studio login | **None.** `createAuthHandle()` is mounted with no options; there is no `/api/auth/*`, `/auth`, or magic-link page. Cloud pages render ungated; guarded APIs return 401. | `src/hooks.server.ts:14`, `src/lib/auth/hooks.ts:14` |
| SDK | `@nexartis/sentinel-sdk` pinned **1.7.0** — no JWKS verification; handlers/pages/client exist but stale. Fleet latest **1.10.0**. | `package.json`, SDK `CHANGELOG.md` |
| Identity binding | `resolveVerifiedShowrunnerIdentity` exists; **no `ShowrunnerIdentityBindingResolver` implementation is wired**, so cloud `showrunnerIdentity` is permanently unavailable. | `src/lib/server/showrunner-identity.ts:24`, `+layout.server.ts:16` |
| Live access | Headless cookie relay (`SHOWRUNNER_COOKIE_HEADER` / `SHOWRUNNER_STORAGE_STATE`), single fixed origin, no per-user identity, no domain/expiry filter. | `src/lib/server/showrunner-live.ts:38-78` |
| Command gate | `/api/showrunner/command` is `requireLocalControlPlane` — a cloud dev/prod studio can never read live Showrunner. | `src/routes/api/showrunner/command/+server.ts:8` |
| Environment | `ENVIRONMENT ∈ local|feature|dev|prod` is deploy-time config; **no runtime selector exists anywhere in the corpus**. | `src/lib/config/runtime.ts`, corpus sweep |
| Showrunner list | RIC gateway `GET /api/showrunners` returns the **global catalog** (Bearer; `creator|broadcaster|admin`). No membership endpoint exists. | gateway `…/showrunners/+server.ts:44-78` |
| Writes | Playlist/branding/team writes exist **only** in showrunner-link, behind its own cookie session + team membership. The gateway has no proxy for them. | showrunner-link `…/playlists/+server.ts`, `…/team/+server.ts` |
| Membership store | `showrunner_team_members` (email, showrunner_did) in each single-tenant showrunner-link D1; no cross-showrunner query. | showrunner-link `src/lib/db/schema/showrunner.ts:157` |
| Env blueprint | Persistent badge + switcher, **declared never inferred**, asymmetric confirm, disruption contract, receipt, effects-converge. No shipped implementation. | `docs/research/cubicle-os-versioning-and-modes-2026-09-10.md:96-124` |

## Decision — one honest auth transport

Eight transport options were tested against source (bearer, cross-domain cookie,
community token, cube-token-handoff, trusted headers, stored per-user session, new
exchange endpoint, iframe). **Only one is both smallest and honest:**

**A′ — the studio forwards the caller's own Sentinel access token as
`Authorization: Bearer`, and showrunner-link gains a *verified* receiver.**

- Receiver verifies the EdDSA JWT against Sentinel JWKS (`iss=aud=nexartis`) before
  trusting claims, then runs its **unchanged** team-membership + `SITE_DID` gate.
- The token is already the studio→gateway transport (`platform-service-adapters.ts:46`);
  showrunner-link is only missing the receiving half.
- Rejected: cross-domain cookie (impossible across registrable domains), community
  token (no email, different `aud`, verifier rejects), handoff token (machine identity
  only), trusted headers (showrunner accepts none), stored per-user session (replayable
  bearer at rest, collides with refresh rotation), full STS exchange (larger; DPoP
  unbuilt), iframe (`X-Frame-Options: DENY`, third-party cookies blocked).

**Named residual:** the identity token is not audience-bound (`aud=nexartis`), so a
stolen token is replayable for its TTL. DPoP is the target and is unbuilt. We must not
claim otherwise.

## Architecture

```
browser ── studio (SvelteKit)
  │           ├─ env cookie (studio_env: dev|prod, httpOnly) ── declared, validated
  │           ├─ per-request env resolve ─→ {sentinelUrl, gatewayUrl, showrunnerUrl, tenantRef}
  │           ├─ Sentinel SDK handle (JWKS) ─→ locals.user, locals.accessToken
  │           ├─ /api/auth/* mount + /auth magic-link page
  │           ├─ /api/showrunners (catalog) ── Bearer ─→ selected-env RIC gateway
  │           ├─ /api/showrunners/select ── Bearer ─→ showrunner-link /api/session-probe
  │           │                                  (membership proof → binding)
  │           └─ existing work surfaces scoped to selected showrunner
  │
  └─ showrunner-link (A′ receiver)
        hooks: Authorization: Bearer → JWKS verify → locals.user
        unchanged: requireShowrunnerApiContext (team membership + SITE_DID)
```

### Environment selection

- Closed enum `dev|prod`, **declared**: default from deployment `ENVIRONMENT`,
  overridable per operator via an httpOnly `studio_env` cookie whose value is validated
  against a fixed server-side registry. Never inferred from Host/URL.
- Registry (single source): `dev` → `dev-sentinel`, `gateway-dev.theric.link`,
  `dev.showrunner.link`; `prod` → `sentinel`, `gateway.theric.link`, `showrunner.link`.
- **Switching invalidates the session**: dev and prod Sentinel are different issuers
  and databases. Clear auth cookies, showrunner selection, and env-scoped caches;
  re-enter unauthenticated. dev→prod requires typed confirmation; prod→dev is one
  click. Environment ≠ authority.
- API/agent code receives the resolved env server-side; no client-supplied base URL
  ever reaches a fetch.

### Login

- SDK bump to **1.10.0** (JWKS verification, optional roles, fail-loud handlers).
- Mount `createAuthHandlers()` at `/api/auth/[...path]`, add `/auth` (email + poll +
  claim), `/auth/magic`, `/auth/verify`, `/auth/verified`.
- Page gate in `+layout.server.ts` (not `protectedRoutes:['/']`, which would swallow
  `/auth` and turn API 401s into 302 HTML). `/api/health` stays public.
- Local runtime keeps its synthetic operator and loopback-only rule; dev/prod require
  Sentinel.

### Showrunner picker and operation

- **Catalog**: selected-env gateway `GET /api/showrunners` with the user's Bearer.
  Rows carry provenance: `catalog` (exists), `membership` (verified), `session` (live).
  Catalog-only rows are visible and not operable — hiding them is the dishonest class.
- **Selection**: `GET {showrunnerUrl}/api/session-probe` with the user's Bearer. A 200
  with membership produces the binding `{actorId, email, did, tenantRef, bindingId,
  verifiedAt, verificationSource:'ocme-showrunner-membership'}`; a non-member is
  `no membership`, never a silent success.
- **Operating**: the selected showrunner scopes studio surfaces; live reads use the
  caller's Bearer (env cookie remains an explicit local/automation fallback, labelled).
  Playlist/team writes go to showrunner-link through A′ once its route coverage is
  opened; until then they are disabled with the classified reason, not faked.

### State machine

`boot → env_resolved → unauthenticated → authenticating → authenticated →
showrunner_unresolved → selecting → operating → expired/blocked`

Forbidden transitions: auth without a declared env; operating without a selection;
env switch preserving a session; timer-driven recovery. Each state has a visible
surface, allowed actions, and a classified refusal.

### Refusal signals

`env_unresolved`, `env_inferred`, `cross_env_session_carry`, `rendering_only_switch`,
`axis_collapsed`, `auth_poll_runaway`, `silent_refresh_loop`, `showrunner_unselected`,
`membership_unverified_as_ready`, `preview_rendered_live`, `badge_without_evidence`,
`coverage_undisclosed`, `credential_in_log`, `silent_fallback`.

## Scope

| Repo | Work |
| --- | --- |
| `musicvideoshow-media-studio` | SDK bump; auth mount; env registry + cookie + switcher; gate; showrunner catalog/select routes; binding resolver; live client bearer; UI states; tests. |
| `showrunner-link` | Verified bearer receiver (JWKS) + membership probe contract; tests. Its cookie path currently *decodes without verifying* — record and fix in the same PR if contained. |

## Board-review questions

1. Is A′ acceptable given the replay residual, or must this wait for audience-bound tokens?
2. Can one deployment safely offer both envs, or must dev/prod be separate deployments
   with only the *link* to the other?
3. Is `/api/session-probe` the right membership proof, and what must it return?
4. What is the minimum first-release surface (catalog + select + identity) vs the full
   operating set?
5. What is testable without operator credentials, and what is headed-only?

## Board round 1 — dispositions (normative; supersedes conflicts above)

Reviewers: security, architecture, UX/NDE. Verdicts: APPROVE WITH CONDITIONS,
APPROVE WITH CONDITIONS, REJECT (UX, on state coverage). All findings accepted.

### P0 security (fix before the feature)

| ID | Finding | Disposition |
| --- | --- | --- |
| S1 | The studio is on sentinel-sdk **1.7.0**, which decodes without signature verification; a forged cookie can set `roles:['owner']` and reach every mutating guard. | **Step 0**: bump to **1.10.0** as a security fix, with the SDK-prescribed real-Ed25519 forged-cookie fail-closed test; register the studio in `sentinel-sdk/consumers.json`. |
| S2 | showrunner-link decodes its session cookie without verification; a forged cookie can reach the admin/team gate and the `SITE_OWNER_EMAIL` bypass. | **Step 0 in that repo**: move its cookie path onto the SDK 1.10 handle (delete `decodeTokenLocally`), same PR as the bearer receiver, with the forged-cookie test. |

### Revised architecture decisions

1. **The environment axis governs the remote plane only.** Sentinel, RIC gateway,
   showrunner-link base URLs and JWKS are selected; studio-owned state (D1, R2,
   queues, service bindings) stays deployment-bound. Any binding-backed route refuses
   when `selected_env != deployment_env` with `cross_env_dataplane_refused`. The
   selector never implies that prod studio data is reachable from a dev deployment.
2. **Environment is declared, not inferred.** Values: `local | dev | prod` for the
   badge, with `local` meaning the deployment's own local plane and remote selection
   still available for catalog/identity. `env_unknown` and `env_unsupported` are real
   states; an unvalidated cookie value can never become a fetch target.
3. **One typed deployment-env module** (validated by `RuntimeSchema`) is the single
   source for origins/JWKS/tenant; the hardcoded `musicvideoshow.ai` default is
   deleted. `parseRuntimeConfig` gets a caller.
4. **Per-request SDK construction, never platform-env mutation.** A
   `resolveSentinelConfig(selectedEnv)` owner supplies `apiUrl`/`jwksUrl`/`baseUrl` to
   a per-request handle. Both envs mint `iss=aud=nexartis`, so **key separation is the
   only env separation**: pin per-env `SENTINEL_JWKS_URL` and test a dev-issued token
   is refused by the prod receiver (and vice versa).
5. **Selection proof is a new bearer contract**, not `session-probe`:
   `showrunner-session-binding/1` in `nexartis-wire-contracts`, served by showrunner-link
   at `GET /api/session-binding` — bearer-only, JWKS-verified, self-only, `no-store`,
   returns `{authenticated, actorId, sub, email, did, siteDid, role, membershipStatus,
   ownerFallback, resolvedAt, source}`. Non-member is `membership:'none'`, never a
   binding. Membership owner is showrunner-link, exclusively.
6. **Picker is a modal gate, not a route.** The app's non-root routes are redirects
   into `/?station=…`; a `/showrunners` page would be a second chrome surface. Use the
   existing `<dialog>` + `use:openModal` family, opened from a chrome badge.
7. **Catalog is global; membership is per-showrunner.** Rows carry provenance
   `catalog | membership | session`. Unprobed rows read **`Not checked`**, never
   `No access`. Probe happens only on selection. 0 / 1 / 100 rows each have a defined
   surface; 1 row is preselected but requires one explicit action.
8. **Auth provenance is tracked.** `locals.authSource ∈ {bearer, session-cookie, test}`;
   binding-backed routes require `bearer`. Identity is never trusted from a weaker path.
9. **Receiver hardening:** ±60 s clock skew on `exp`/`nbf`, reject `iat > now+60 s`,
   declared JWKS-outage policy (fail closed, loud class), `Cache-Control: no-store`,
   rate limit, machine routes refuse user bearers, `locals.principal.source` set.
10. **First release is read-only for Showrunner writes.** Live reads use the caller's
    bearer; playlist/branding/team writes stay disabled with a classified reason until
    the write-path conditions (fresh `validateToken`, immutable-identity membership,
    idempotency) are met. No fake success, no cookie fallback.
11. **Local bypass is preserved exactly** (`MEDIA_STUDIO_RUNTIME==='local' &&
    ENVIRONMENT==='local'`); local/feature remain functional without Sentinel, and the
    local control plane stays loopback-only.
12. **SSR env**: `+layout.server.ts` returns `studioEnv`; the badge is rendered in the
    first HTML, never flashed.

### UX corrections adopted

- Full state × event × transition table, including `env_unknown`, `env_unsupported`,
  `sentinel_unreachable`, `auth_waiting` (deadline), `auth_link_expired`,
  `auth_poll_timeout`, `catalog_forbidden`, `catalog_error`, `catalog_unreachable`,
  `catalog_empty`, `membership_denied`, `probe_error`, `selection_lost`,
  `session_expired`, `env_switch_busy`, `write_outcome_unknown`.
- Badge sits in the master header beside the brand; the switcher lives in the dialog
  it opens, never in the status live region. One shared `EnvironmentBadge` across all
  three chrome families.
- New AA-proven `--color-env-prod*` tokens (solid fill + on-accent text ≥ 4.5:1); the
  generic `Badge` is not reused for environment.
- The copy deck from the UX review is normative; banned strings include "Connected",
  "Live" before probe, "Verified" without a time, "Secure/Safe/Protected", "Success"
  on a link request, "Nothing was lost" when the outcome is unknown.

### Acceptance set (supersedes the earlier list)

A1–A22 as specified by the UX board: CI-mockable rows for every state, refusal and
keyboard/focus path; headed-only rows for real magic-link delivery, real dev/prod
membership, real gateway scopes, JWKS rotation/outage, and a live Showrunner session.
`playwright.config.ts` starts `ENVIRONMENT=local`, so dev/prod cases need a per-suite
server env or a layout mock.

### Sequencing (from the architecture board)

1. Studio SDK 1.10.0 + forged-cookie test (no UX change; local stays identical).
2. Deployment-env module; delete the hardcoded origin; wire `parseRuntimeConfig`.
3. Auth mount + `/auth` page + page-gate allowlist (pages 302, APIs 401).
4. `showrunner-session-binding/1` contract + showrunner-link PR (verified cookie +
   bearer, binding route, machine-route refusal, forged-cookie test).
5. Binding resolver in the studio.
6. Catalog route with provenance (catalog-only not operable).
7. Selection route → binding; loud `showrunner_binding_unavailable` when the receiver
   is absent.
8. Badge + dialog switcher + state machine + refusal emitters/tests.
9. Live reads via caller bearer; cookie relay local/automation-only and labelled.
10. Writes last (out of first-release scope).
