<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Plan report — media studio works for every Showrunner (2026-11-14)

Status: **plan approved by two board rounds with conditions**; implementation not started.
Inputs: `showrunner-fleet-plan-2026-11-14.md` (research + both board rounds),
the shipped release-1 PRs (studio #44, tenant `musicvideoshow-ai#684`, contracts #98),
and the canon (`nexartis-system-architecture`).

---

## 1. Executive summary

Today the studio operates **one** Showrunner per environment because it resolves a single
`SHOWRUNNER_BASE_URL`. The registry already knows every active Showrunner and every site,
but the studio reads the showrunner-level catalog, which carries no address.

To work for all Showrunners, three things must change:

1. **Registry**: one publish-safe site directory with a derived `site_origin`; the
   creator-readable `[slug]/sites` route must stop returning infrastructure columns.
2. **Core cubi** (`showrunner-link`): a template-owned, verified
   `GET /api/session-binding` (plus the live P0 cookie-verification fix), rolled out to
   every active site by Pegasus.
3. **Studio**: read the site directory, list every Showrunner, probe membership on
   selection at that Showrunner’s site, and operate it read-only.

Release 1 (already shipped) is the bound-Showrunner slice; this plan generalises it.
**No federation/proxy plane** is introduced: the studio calls each site directly with the
caller’s Sentinel bearer, which is the A′ transport already in production.

The first blocking act is not code: **there is no fleet census**. No document or endpoint
counts active/addressable sites per environment today.

---

## 2. Decisions of record

| ID | Decision |
| --- | --- |
| **D1 — authorization vs transport** | **Showrunner is the authorization unit; site is the transport unit.** Membership is `(sub, showrunner_did)` on the shared per-env D1. The picker is Showrunner-first; a site step appears only when the Showrunner has >1 addressable active site. Selecting a different site never changes membership. |
| **D2 — address contract** | **`domain` is the only host truth.** `site_origin = https://{domain}` is derived server-side and never stored. No `operate_url`, no `public_host` in release 1. Active ⇒ custom domain; domainless active rows are `site_address_missing`, named and excluded from the rollout denominator. `workers.dev` is not a fallback (tenants run `workers_dev:false`). |
| **D3 — receiver home + proof** | Template-owned route `src/routes/api/session-binding/` in `showrunner-link`, listed in `protectedPaths`. It proves identity with **Sentinel `POST /auth/validate`** (server-side, revocation-aware), so `source:'sentinel-validate'` stays true. The cookie path is fixed separately with the SDK JWKS verifier. `src/lib/auth/*` (cubestore-owned) is **not** edited. |
| **D4 — audience residual** | The identity token is `aud=nexartis`, not `aud=tenant_id`. Release 1 records `replay_residual` (blast radius = N sites × TTL) and caps cross-site access at **≤15 min**. Per-site audience is an SDK + Sentinel release, not config. |
| **D5 — membership identity** | Membership binds to `sub`; email becomes display/notification only. Owner fallback is `sub`-anchored. Migration emits `membership_email_only` while email-only rows remain. Shared-D1 schema owner = `ocmeregistry-com`; `showrunner-link` carries the twin schema in the same commit. |
| **D6 — DID shape** | `site_did` is dual-read: SCID-first (ADR-2026-09-15, Accepted) and legacy domain-first. No fixed-segment-index parsing. `site_did` is **not durable** across recycled-domain redeploys; selection keys on `showrunner_did` and re-resolves the site. |
| **D7 — rollout shape** | Direct site calls; no federation endpoint. Shadow the auth change, canary on `dev.showrunner.link` + one tenant, then batches with per-site isolation. Each site rolls back to its previous Worker version; **sites roll back before the studio**. |
| **D8 — release class** | Template auth is an incident-class security change (final auditor + security review). Registry change is an additive migration. No required-check/ruleset change, so no release-gate ADR is required unless that changes. |

---

## 3. Target architecture

```
studio (selected env)
  ├─ GET gateway /api/sites?…             one call · active-only · publish-safe
  │     {site_did, showrunner_did, showrunner_slug, site_slug, name,
  │      character_badge_*, domain, site_origin, status:'active'}
  ├─ group by showrunner_did → addressable sites (domain present)
  ├─ picker: Showrunner first → site step only when >1 addressable site
  ├─ GET {site_origin}/api/session-binding   Bearer = caller's Sentinel token
  │     verified by the site via Sentinel /auth/validate
  │     → {did, siteDid, role, membershipStatus, ownerFallback, resolvedAt, source}
  └─ operate read-only against that site (direct fetch; no proxy plane)
```

**Site origin validation (before every fetch):** https only, port 443, no userinfo,
no query/fragment, IDNA-ASCII FQDN with ≥1 dot, no IP literal in any form, deny
`localhost`/`.local`/`.internal`/`.arpa`/`.test`, origin must equal the registry-derived
`site_origin`, `redirect:'error'`, `cache:'no-store'`, timeout, bounded body.
The registry write gate is the primary SSRF control; runtime validation is defence in depth.

---

## 4. Registry contract (owner: `ocmeregistry-com`)

### 4.1 Schema

```sql
-- migration: add sentinel_sub to showrunner_team_members (shared D1, Registry ledger)
ALTER TABLE showrunner_team_members ADD COLUMN sentinel_sub TEXT;
CREATE INDEX idx_showrunner_team_members_sub ON showrunner_team_members(sentinel_sub, showrunner_did);

-- activation invariant (enforced on POST and PATCH; data repaired before enforcement)
--   status = 'active' => domain IS NOT NULL AND domain <> ''
```

No new address column in release 1. `site_origin` is derived.

### 4.2 One publish-safe projection

Used by `publish-targets`, `[slug]/sites`, and `/api/sites/[site_did]`. `[slug]/sites`
must stop `SELECT *` and return only:

```
site_did, showrunner_did, showrunner_slug, site_slug, name,
character_badge_name, character_badge_label,
domain, site_origin, status:'active'
```

Excluded at the projection: `worker_name`, `d1_database_id`, `r2_bucket_name`,
`owner_email`. A route test seeds a row with every column and asserts the serialized key
set equals the allowlist.

### 4.3 Domain validation at write

Lowercase LDH FQDN, ≤253 chars, ≥1 dot, labels ≤63, no leading/trailing hyphen; reject
scheme, path, port, userinfo, wildcard, IP literals (dotted, decimal, hex, octal, IPv6,
v4-mapped, bracketed), `localhost`, `.local`, `.internal`, `.arpa`, `.test`. A refused
domain writes no row.

### 4.4 DID parsing

Dual-read SCID-first and legacy domain-first. Fix the registry repair/backfill parser
that currently assumes a fixed domain segment; add both fixtures.

---

## 5. Core cubi changes (owner: `showrunner-link`)

1. **SDK floor ≥1.9.2** (JWKS verifier). Bump the template.
2. **Fix the live P0**: replace both `decodeTokenLocally` sites in
   `src/hooks.server.ts` with the SDK JWKS verifier; forged/expired/JWKS-unreachable
   tests; shadow first (`would_have_refused`), then enforce.
3. **Add `GET /api/session-binding`** (template-owned):
   - Bearer only; a valid cookie session without `Authorization` is 401.
   - `POST {SENTINEL_API_URL}/auth/validate` with the bearer; only `valid` proceeds.
   - Tenant derived from `SITE_DID`; no request parameter ever supplies a tenant/DID.
   - Membership via `getTeamMember(showrunnerDid, sub)` with owner fallback `sub`-anchored.
   - `Cache-Control: no-store` on 200/401/429/500; rate limit keyed by verified `sub`
     with `Retry-After`; contract-shaped 429.
   - Log allowlist only: `{class, outcome, actorId_prefix, durationMs}`.
4. **`protectedPaths`**: add `src/routes/api/session-binding/` and any new
   template-owned module, so cubestore/template sync preserves them.
5. **Twin/drift**: a shared `contracts/showrunner-session-binding.v1.json` consumed by
   both receivers (`showrunner-link` and `musicvideoshow-ai`); fixed keys, status matrix,
   `source` literal. `CUBE_OWNER_EMAIL` → `SITE_OWNER_EMAIL` reconciled.
6. **Tests**: forged cookie (tamper/foreign key same kid/alg none/HS256/truncated),
   expired/nbf/iat, JWKS outage, admin role does not grant membership, bearer 200,
   cookie-only 401, machine route refuses bearer, cross-env token refused, 429, no-store,
   log hygiene, `membership_email_only`.

`src/lib/auth/*` is cubestore-owned and must not be modified.

---

## 6. Studio changes (owner: `musicvideoshow-media-studio`)

1. **Directory route** `GET /api/showrunners`: one selected-env Gateway `/api/sites`
   call; closed row shape; group by `showrunner_did`; derive `site_origin`; validate;
   never probe during list render/SSR.
2. **Selection cookie**: key on `showrunner_did` (+ slug). **Remove `siteDid`** from the
   cookie; re-resolve the site on every read. Reject a cookie carrying an address.
3. **Picker**: Showrunner-first; provenance derived from addressable sites:
   - `member · checked <time>`, `owner`, `selectable` (“Membership not checked”),
     `none`, `check-failed` (“Couldn't check — …”, retry), `listed` (“No public address”).
   - `unreachable` merges into `check-failed`; `listed` stays separate; `none` is never a
     transport failure; `owner` never renders as member.
4. **Site step** only when >1 addressable active site; domain-first order; site label in
   every name surface when >1.
5. **Probe on selection**: selection persists immediately; probe once against the resolved
   `site_origin`; operate blocked until resolved; on failure selection is **kept** and
   retry is offered. One probe per request; no cross-request memo (stateless Worker).
6. **Direct calls** to the site; remove the bound-`SHOWRUNNER_BASE_URL` assumption for
   cloud (keep it as the labelled local/automation fallback).
7. **Refusals**: reuse `membership_denied`, `selection_binding_mismatch`,
   `showrunner_binding_unavailable`, `probe_forbidden`, `probe_rate_limited`,
   `showrunner_binding_contract_mismatch`; add `site_address_missing`,
   `site_address_invalid`. No synonyms.
8. **Tests**: directory fixture (7 showrunners / 9 sites), no probe on list render,
   site step, archived-site re-resolution, cookie schema rejects `siteDid`,
   SSRF matrix, cross-env, log hygiene, axe/focus, env-switch clearing.

---

## 7. Repo / owner map

| Repo | Change | Owner | Gate |
| --- | --- | --- | --- |
| `ocmeregistry-com` | publish-safe projection, domain write gate, `sentinel_sub` migration + shared-D1 ledger, DID dual-read | Registry | one PR → dev; ADR-D |
| `the-registry-interface-cube-gateway` | pass-through only; normalize `site_origin`; add no fields | Gateway | one PR → dev |
| `nexartis-wire-contracts` | `showrunner-session-binding/1` + shared golden contract artifact | Contracts | one PR → dev |
| `showrunner-link` | SDK floor, verified cookie, bearer receiver, protected paths, twin test | Core Cubi | one PR → dev; incident-class review |
| `musicvideoshow-ai` | reference receiver twin/drift; owner email var reconcile | AIMVS | one PR → dev |
| `sentinel-sdk` | verifier floor; per-site audience (next release) | SDK | release + consumers floor |
| `sentinel` | `aud=tenant_id`, 5–15 min (next release) | Auth | ADR-C |
| `pegasus-horizon-breakthrough` | census, canary, batch rollout, post-setup domain enforcement | Pegasus | **source not in workspace — clone or BLOCKED** |
| `musicvideoshow-media-studio` | directory, picker, site step, probe-on-selection, cookie re-key | Studio | one PR → dev |

---

## 8. Phased roadmap

### Phase 0 — Census (blocking, no code beyond a script)

- Add `scripts/census-showrunner-sites.mjs` (`--input` hermetic, `--from-d1` headed).
- Per-env D1: active/archived/pending counts, distinct showrunners, active-without-domain
  list, digest; corroborate with `publish-targets.total`.
- Output `docs/delivery/census/<env>.golden.json` + NDJSON.
- **Exit**: pinned counts and digest for dev and prod; denominator agreed
  (active ∧ addressable). No rollout without it.

### Phase 1 — Contracts + registry read path

- Publish-safe projection in `publish-targets`/`[slug]/sites`/`site_did`; route tests.
- Domain write validation + activation invariant (enforce after repair).
- Gateway normalization; golden contract artifact.
- **Exit**: creators can no longer see `worker_name`/`r2`/`d1`/`owner_email`; every
  active row exposes `domain` + derived `site_origin` or is explicitly addressless.

### Phase 2 — Core Cubi receiver

- SDK floor, verified cookie (shadow → enforce), bearer receiver, protected paths.
- Canary: `dev.showrunner.link`, then one tenant dev site; shadow counters.
- AIMVS twin/drift.
- **Exit**: receiver passes the full matrix in both repos; canary green; forged-cookie
  test red-before/green-after.

### Phase 3 — Studio fleet picker

- Directory route, Showrunner-first picker, site step, probe-on-selection, cookie re-key,
  refusals, copy deck, axe.
- Stub-plane fixtures 7/9; no probe on list render.
- **Exit**: all fixture showrunners listed; addressable ones selectable; domainless
  honestly `listed`; membership none/owner/failure correct; directives honoured.

### Phase 4 — Fleet rollout (Pegasus)

- Batch active ∧ addressable sites; per-site isolation; canary already green.
- Per-site rollback to previous Worker version; sites roll back before the studio.
- **Exit**: 100% of addressed active sites answer the binding contract; zero status flips
  on failure; rollback drill recorded.
- **Blocker**: Pegasus source is not in this workspace. Clone
  `Nexartis/pegasus-horizon-breakthrough` or record `BLOCKED {source_unavailable}`.

### Phase 5 — Prod

- Sites can reach prod independently; studio prod stays blocked by
  `d1_database_id_shared` (X-1: distinct prod D1 + migrations).
- **Exit**: prod census, prod canary, `config:verify --env prod` = 0.

### Phase 6 — Audience confinement (next release)

- `aud=tenant_id`, 5–15 min, per-site receiver verification; retire `replay_residual`.

---

## 9. Test plan

**Required (hermetic, no credentials):** publish-safe key-set projection; no `SELECT *`;
domain write table; `site_origin` derivation; DID dual-read; directory fixtures;
no-probe-on-list; site step; cookie schema rejects `siteDid`; SSRF fetch table;
receiver forged-cookie/bearer/cookie-only/machine-route/cross-env/429/no-store/log;
twin golden drift; refusal registry; existing baseline (lint, check, unit, worker,
desktop, default e2e, build, tokens, license, secrets).

**Headed / post-deploy (QA-owned):** `census --from-d1`; live `publish-targets.total`;
`dev.showrunner.link` canary + shadow counters; batch rollout + rollback drill; real
magic-link login; real dev/prod membership; JWKS rotation/outage; CF rate-limit PoP
behaviour; DNS-rebinding probe; template-overwrite proof after a real Pegasus deploy.

**CI conditions before a release-gate claim:** wire the auth-plane suite into CI as its
own job with `retries:0`; move the auth local plane off 5176 (use 5178); name the
rate-limit store; drop the cross-request probe memo; add the dev-only site-origin fixture
map plus bundle-hygiene gates.

---

## 10. Security summary

- **Live P0** in `showrunner-link`: unverified session-cookie decode. Fixed in Phase 2,
  shadowed first; forged-cookie tests are the receipt.
- **Replay residual**: `aud=nexartis`; N sites × TTL; cap ≤15 min; named in the contract
  and the plan; per-site audience is Phase 6.
- **SSRF**: registry write validation is the control; runtime origin equality is defence
  in depth; no IP literals/localhost/private; `redirect:'error'`; no-store; timeout.
- **Membership**: `sub`-bound; email display-only; owner fallback `sub`-anchored;
  shared-D1 isolation tested at the data layer (tenant never a parameter).
- **Logs**: allowlist only; never token, cookie, binding body, raw email, JWKS, gateway
  secret.
- **Environment**: per-env JWKS; env derived from the DID host, not `ENVIRONMENT`;
  dev token refused at a prod site; disjoint key sets.

---

## 11. Rollback

| Layer | Verb | Result |
| --- | --- | --- |
| Site Worker | per-site `wrangler rollback` to the previous version | studio sees `showrunner_binding_unavailable {receiver_absent}`, rows stay honest |
| Studio | previous deployment | selection cookie shape unchanged (showrunner only) |
| Registry | additive migration only; no destructive columns | old consumers keep working |
| Order | **sites first, studio second** | no studio left calling an unclassifiable receiver |

The selection cookie must never carry an address or a site DID; that invariant is what
makes rollback safe.

---

## 12. Open gates

| Gate | Owner | Effect |
| --- | --- | --- |
| Fleet census (dev/prod) | Operator credential / QA | rollout denominator; no rollout without it |
| Pegasus source clone | Operator | Phase 4 unverifiable/unavailable until cloned |
| Distinct prod D1 + migrations | Operator | studio prod promotion blocked |
| Sentinel `aud=tenant_id` release | Auth team | removes `replay_residual` (Phase 6) |
| `email_endpoint` approvals | Provider | login on deployed planes |
| Active ⇒ domain data repair | Registry + site owners | domainless rows remain `site_address_missing` until fixed |

---

## 13. Acceptance (release)

1. Every active, addressable Showrunner in dev and prod appears in the studio picker with
   one of `member / owner / selectable / none / check-failed / listed`.
2. Selecting any addressable Showrunner resolves its site and produces a verified binding
   or an explicit refusal; `site_address_missing` is never a failed probe.
3. No probe occurs during list render; one probe per selection; the matrix passes on the
   7/9 fixture.
4. The publish-safe projection contains no infrastructure columns; `[slug]/sites` and
   `publish-targets` agree byte-for-byte on the closed key set.
5. `showrunner-link` forged-cookie and bearer matrices pass; the twin drift test passes
   against `musicvideoshow-ai`.
6. Census digest and endpoint total agree per env; rollout denominator named.
7. Local-first stations and the existing release-1 behaviour remain unchanged.

## 14. Explicit non-goals (release 1)

- No federation/proxy endpoint; no credential storage; no iframe.
- No showrunner writes (unchanged from release 1).
- No `operate_url`/`public_host`; no workers.dev fallback.
- No per-site audience tokens (Phase 6).
- No probing every row; no cross-request probe memo.
- No changes to cubestore-owned `src/lib/auth/*`.
