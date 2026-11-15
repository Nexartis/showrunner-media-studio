<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Showrunner fleet access — design synthesis and plan (2026-11-14)

Goal: the media studio must work for **every active Showrunner** in the selected
environment (dev/prod), not only the one this deployment is bound to.
Research: registry (`ocmeregistry-com`), gateway, `ocmeco-org`, the showrunner core
cubi (`showrunner-link`), and the product/system architecture canon.

## 1. What the registry actually holds

`showrunner_sites` is the source of truth (`ocmeregistry-com/src/lib/db/schema/showrunner-sites.ts`):

| Column | Meaning | Publish-safe? |
| --- | --- | --- |
| `site_did` | `did:webvh:<registry>:showrunner:<sr-slug>:site:<site-slug>` | yes |
| `showrunner_did` / `showrunner_slug` | parent showrunner identity | yes |
| `site_slug` / `name` / character badge | display | yes |
| `domain` | custom domain (optional) | yes |
| `worker_name` | backing Worker | **no** — deliberately excluded |
| `d1_database_id`, `r2_bucket_name`, `owner_email` | infrastructure | **no** |
| `status` | `pending` / `active` / `archived` | active only |

Active-only, publish-safe directory: `GET /service-binding/publish-targets`
(one D1 query, excludes `worker_name`/`d1`/`r2`/`owner_email`, includes `domain`).
Public path: Gateway `GET /api/sites` → proxies publish-targets, normalizes to
`{site_did, showrunner_did, showrunner_slug, site_slug, name, domain, status}`.

`GET /api/showrunners` (Gateway) is showrunner-level only — **no address**.
`ocmeco-org` has **no listing route**; it only proxies `showrunners/search` and
branded-content reads. The Gateway is the correct source.

Dev and prod are separate registry D1s behind separate Gateways
(`gateway-dev.theric.link` / `gateway.theric.link`); the studio already selects by env.

## 2. How a Showrunner is deployed

`showrunner-link` is a **Core Cubi template deployed once per site**:
- `SITE_DID` and `CUBE_SLUG` are deploy-time vars; the parent showrunner DID is derived.
- `wrangler.jsonc` route = the site domain (`showrunner.link`, `dev.showrunner.link`, …).
- Pegasus `cubes-driver` registers the site into `showrunner_sites` after deploy
  (`scripts/post-setup-cubicube.sh` sends `domain` + `workerName`).
- Team membership lives in the site deployment's D1:
  `showrunner_team_members(email, showrunner_did)` + `SITE_OWNER_EMAIL` fallback.
- `src/lib/auth/*` is a **cubestore SDK file** (“DO NOT MODIFY”, overwritten every
  deploy); `src/hooks.server.ts` and `cube.jsonc` are template-protected.
- `src/hooks.server.ts` currently **decodes the session cookie without verifying it**
  (`decodeTokenLocally`) — an auth-bypass class already recorded as a P0.

Consequence: adding a route to `showrunner-link` is not enough by itself — it must be
template-owned (protected path) and **rolled out to every active site** by Pegasus.

## 3. The two structural gaps

**Gap A — address.** The catalogue the studio reads (`/api/showrunners`) has no
reachable address. The site directory has `domain`, but `worker_name` is deliberately
not public, and a site without a custom domain has **no public address** in the
publish-safe contract. “Works for all Showrunners” therefore requires either:
- **A1**: a publish-safe `operate_url` on `showrunner_sites`, derived at registration
  from `domain` (preferred) or the workers.dev URL; exposed in publish-targets and
  `[slug]/sites`; or
- **A2**: require a custom `domain` for every active site (registry validation), and
  treat domainless rows as `unreachable` until fixed.

**Gap B — receiver.** Only `musicvideoshow-ai` (the AIMVS app) accepts the studio’s
bearer today. Every other Showrunner is a `showrunner-link` tenant whose only identity
path is its own cookie session. To operate them, the core cubi must ship:
- `GET /api/session-binding` (contract `showrunner-session-binding/1`), bearer-only,
  server-side verified, returning the site’s showrunner DID + membership;
- a **verified** session path (JWKS), replacing the unverified local decode;
- protection from cubestore overwrite (template-owned route/module + `protectedPaths`);
- a Pegasus rollout to all active sites.

## 4. Proposed design

```
studio (selected env)
  ├─ GET gateway /api/sites                 one call, active-only, publish-safe
  │     rows: site_did, showrunner_did, slug, name, domain, operate_url?, status
  ├─ group by showrunner_did → primary site rule
  │     1) site with a custom domain (active), 2) operate_url, 3) otherwise unreachable
  ├─ GET {site origin}/api/session-binding   bearer = the caller's Sentinel token
  │     verified per env JWKS; returns {did, siteDid, role, membershipStatus, ownerFallback}
  └─ operate the selected showrunner read-only against that site origin
```

- The studio never stores credentials and never proxies tenant traffic; it calls the
  site directly with the caller’s bearer (A′ transport already shipped).
- Addresses come only from the registry response; the studio validates them
  (https, no userinfo, no IP literal/private host, no redirect) before any fetch.
- Dev/prod separation stays: gateway + registry row set per selected env; each site
  verifies the token with its env’s JWKS.
- Membership is per site deployment; the primary-site rule must be explicit and shown.
- Multi-site showrunners: pick a primary site with a visible “site” chip; never silently
  merge two sites’ membership.
- Local/automation keeps the explicit `SHOWRUNNER_BASE_URL` cookie-relay fallback,
  labelled; cloud never uses it.

## 5. Repo changes

| Repo | Change | Risk |
| --- | --- | --- |
| `showrunner-link` (core cubi) | SDK 1.10; verified cookie + bearer in `hooks.server.ts`; `GET /api/session-binding`; protected paths; tests | template-wide; all tenants |
| `pegasus-horizon-breakthrough` | post-setup sends `operate_url` (or domain enforcement); redeploy all active sites | fleet rollout |
| `ocmeregistry-com` | add `operate_url` column + migration; expose in publish-targets / `[slug]/sites`; active-domain policy if A2 | schema + contract |
| `the-registry-interface-cube-gateway` | normalize/pass `operate_url`; optionally add it to `/api/showrunners` | contract |
| `nexartis-wire-contracts` | bump `showrunner-session-binding/1` only if fields change; add site-address contract if needed | additive |
| `musicvideoshow-media-studio` | replace bound-showrunner resolution with directory + primary-site; remove `SHOWRUNNER_BASE_URL` as the only path; picker shows all rows | feature |

## 6. Architecture coherence

- **SA-1**: every site is a Worker with a `fetch` contract; the studio calls it directly.
  No new proxy plane, no second runtime.
- **ADR-2026-09-18 (proposed)**: two authenticated subjects; the tenant is derived from
  `SITE_DID` inside the site, never passed by the studio.
- **ADR-035**: no iframe; server-to-server bearer.
- **Core Cubi ownership**: do not edit `src/lib/auth/*` (cubestore-owned). Add a
  template-owned verified-auth module and route, listed in `protectedPaths`.
- **Release uniformity**: one PR to `dev` per repo; Pegasus rollout is the deploy act;
  no per-site hand edits.
- **Refusals**: `site_address_missing`, `site_address_invalid`, `site_address_untrusted`,
  `showrunner_binding_unavailable`, `membership_none`, `cross_env_dataplane_refused`.

## 7. Board questions

1. Is `operate_url` the right registry contract, or should active sites be required to
   carry a custom domain (A2)?
2. Should the receiver live in `showrunner-link` (template) or in the cubestore
   `cube-sentinel-v1` SDK (every Cube, not just Showrunner)?
3. Primary-site rule for multi-site showrunners: domain-first, newest-active, or an
   explicit registry `primary` flag?
4. Rollout: can Pegasus redeploy every active site safely, and what is the canary and
   rollback?
5. Does the studio call each site directly, or should the Gateway expose a single
   federation endpoint (one address, server-side fan-out)?
6. What is the minimum release: domain-bearing sites only (honest `unreachable` for the
   rest), or block until every active site has an address?

## Board round 1 — dispositions (normative; supersedes conflicts above)

Reviewers: architecture/registry, security, rollout/ops. All three returned
APPROVE WITH CONDITIONS or NOT READY. Every finding is accepted.

### Corrected registry contract

1. **One publish-safe site projection, owned by `ocmeregistry-com`
   `/service-binding/publish-targets`.** `[slug]/sites` currently `SELECT *` and
   re-exposes `worker_name`/`r2_bucket_name` to creators; that is a leak and must be
   narrowed in the same release. The Gateway is a pass-through view and adds no fields.
   Closed key set: `site_did, showrunner_did, showrunner_slug, site_slug, name,
   character_badge_{name,label}, domain, origin, status:'active'`.
2. **No `operate_url`.** A stored URL is a second address of truth and a validation
   surface. Store at most a `public_host` hostname (no scheme/path/port/userinfo) and
   derive `origin = https://{domain ?? public_host}` server-side. For release 1 the
   rule is **active ⇒ custom domain** (A2): domainless active sites are
   `site_address_missing`, named and excluded from the rollout denominator.
3. **`workers.dev` is not a fallback**: tenants ship `workers_dev:false` and deploy
   into a dispatch namespace; a domainless site has no public address.
4. **`site_did` is not durable.** A recycled-domain redeploy mints a new site DID and
   archives the predecessor. Studio selection keys on `showrunner_did` and re-resolves
   the site; no long-lived `siteDid`, no address in the selection cookie.

### Corrected identity model

5. **Site = deployment/transport; Showrunner = authorization.** Membership is
   `(email, showrunner_did)` on a **shared per-env D1**, not per-site; `site_did` is
   nullable and not in the PK. “Never merge two sites’ membership” is impossible and is
   removed. The picker is showrunner-first, with an explicit site step when a showrunner
   has more than one active site.
6. **Membership binds to `sub`, not email.** Persist `sentinel_sub` on first resolution;
   key by `(sub, showrunner_did)`; email is display/notification only; owner fallback is
   `sub`-anchored against a stored owner subject, never an email string. Emit
   `membership_email_only` during migration.
7. **Primary-site rule v1 = domain-first, show-all.** No `primary` flag, no
   newest-active default. Membership is showrunner-scoped, so site choice does not
   change authorization.

### Corrected receiver

8. **Template route + SDK verifier.** `showrunner-link` owns
   `src/routes/api/session-binding/` (added to `protectedPaths`); the verification
   primitive comes from `@nexartis/sentinel-sdk` (`createJwksVerifier`) — do **not** edit
   `src/lib/auth/*` (cubestore-owned). Add `sentinel-sdk` to the repo table with a floor
   of **≥1.9.2** (audience/claims) and shadow-mode the hook change.
9. **Keep `source:'sentinel-validate'` true** by calling Sentinel `/auth/validate`
   server-side in the receiver (the AIMVS pattern). A JWKS-only receiver must not claim
   that literal; if local verification is wanted, add a new `source` literal as a major
   contract bump.
10. **Fix the live P0 in the same template release**: replace both
    `decodeTokenLocally` sites in `showrunner-link/src/hooks.server.ts` with the SDK
    JWKS verifier; forged-cookie, expired, JWKS-unreachable and admin-role tests.
11. **AIMVS is the reference, not a tenant**: it has no `cube.jsonc`/template marker.
    Keep it as the reference implementation and add a twin/drift test; reconcile
    `CUBE_OWNER_EMAIL` → `SITE_OWNER_EMAIL`.

### Corrected security

12. **Audience residual named, not hidden.** The identity token is `aud=nexartis`;
    canon requires `aud=tenant_id`, 5–15 min. Release 1 records `replay_residual`
    (blast radius = N sites × TTL), caps cross-site access at ≤15 min, and schedules
    per-site audience as the next release. Do not imply isolation.
13. **SSRF gate.** Validate at the registry write (lowercase LDH FQDN, ≥1 dot, ≤253
    chars, no scheme/path/port/userinfo/wildcard, no IP literal in any form, deny
    `localhost`/`.local`/`.internal`/`.arpa`/`.test`) and again before every fetch
    (https, port 443, no query/fragment, origin equals the registry-normalized origin,
    `redirect:'error'`, `no-store`, timeout, bounded body). DNS rebinding is stated as a
    residual; the registry write gate is the control.
14. **Receiver perimeter**: bearer-only (cookie cannot satisfy it), rate limit keyed by
    verified `sub` with `Retry-After`, `no-store` on 200/401/429/500, log allowlist
    `{class,outcome,actorId_prefix,durationMs}`; never log tokens, cookies, binding body,
    raw email, JWKS or `X-Gateway-Secret`. Machine routes refuse user bearers.
    Per-env JWKS separation is asserted (dev token refused at a prod site; disjoint key
    sets; env derived from the DID host, not `ENVIRONMENT`).

### Corrected rollout

15. **Census is blocking.** No fleet count exists today. Require a repo-owned
    `scripts/census-showrunner-sites.mjs`: per-env D1 `GROUP BY status`, active/domainless
    counts, distinct showrunners, a digest; corroborate with the publish-targets `total`.
    Rollout denominator = **active AND addressable**; domainless rows are named and
    excluded, never silently dropped.
16. **Canary + shadow + batching + rollback.** Shadow the hook verification first
    (`would_have_refused`), canary on `dev.showrunner.link` + one tenant dev site, then
    batches with per-site isolation. Each site rolls back to its previous Worker version;
    **sites roll back before the studio**, which then sees `showrunner_binding_unavailable
    {receiver_absent}` and renders honest `unreachable` — nothing fabricated.
17. **No federation endpoint in release 1.** Direct site calls; the Gateway is the
    directory only. `publish-targets` does not guarantee operable (no `r2_bucket_name`
    filter) — do not promise it.
18. **Prod**: sites can reach prod independently; the studio’s prod promotion stays
    blocked by `d1_database_id_shared` (X-1).

### Corrected vocabulary

19. Reuse existing classes (`membership_denied`, `selection_binding_mismatch`,
    `showrunner_binding_unavailable`, `probe_forbidden`, `probe_rate_limited`,
    `showrunner_binding_contract_mismatch`); add only `site_address_missing`,
    `site_address_invalid`, `site_address_mismatch`. No synonyms.
20. Provenance gains **`selectable`** (address known, membership unprobed). Probe only on
    selection: ≤1 probe per read/selection, 5 s timeout, 60 s memo; never probe during
    list render/SSR.
