<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Media Studio final-pass independent audit — 2026-11-13

> **HISTORICAL BASELINE — SUPERSEDED 2026-11-14.** The counts and verdicts in
> this record were measured during that round and are kept as history. They are
> **not current state**. The current measured baseline and the remaining gaps
> live in [studio-independent-audit-2026-11-14.md](studio-independent-audit-2026-11-14.md).

Scope: commit `79a9f24` (final UI/UX pass) on `feat/media-studio-refactor-train`.
Method: independent read-only audit lane against the live tree, plus a full baseline gate run.

## Baseline (measured before any change)

```text
pnpm run check                     0 errors, 0 warnings
pnpm run lint                      clean
pnpm run test:unit                 77 files / 453 tests
pnpm run test:mcp                  24/24
pnpm run build                     pass
pnpm run test:fleet-conformance    PASS
node scripts/design-token-gate.mjs 0 raw hex (pinned 0), clean
node scripts/license-gate.mjs      456 tracked / 0 uncovered
```

## Verified claims

- 9 stations, Home default, `isValidStation` guards deep links.
- No `RoadmapReviewBoard` references remain (component, test, export, intent).
- Native `⌘K` palette present; no new UI dependency.
- Design-token ratchet at **0** raw hex for the pinned studio components.
- Live Showrunner adapter and `/api/showrunner/command` exist.
- `scripts/playlist-handoff.mjs` exists and is wired to `handoff:validate`.
- Final-wheel evidence route and Home card exist.

## Defects found

### P0

1. `src/routes/api/compilation/finalize/+server.ts:126-136` — `compilationId`
   is built with `.slice(0, 20)` while `mcp/native-compilation-render.ts:218`
   requires exactly 32 hex chars (`/^media-compilation-[a-f0-9]{32}$/u`).
   Every HTTP finalize therefore throws `invalid_request` and returns
   `500 finalization_failed` before ffmpeg runs. The MCP path uses 32, so the
   two paths disagree. The e2e final-review spec mocks the route, which is why
   the pass masked it.

### P1

2. `src/routes/api/showrunner/command/+server.ts:6-8` — the only new route with
   no `requireLocalControlPlane(event)` guard. On the deployed Worker an
   unauthenticated caller can drive the server-side Showrunner fetch and read
   live submissions (including `creatorEmail`).
3. `src/lib/server/branding-service.ts:276-301` — `spawn('pnpm', …)` has no
   `error`/`exit` listener; `ENOENT`/`EACCES` terminates the sidecar and the job
   stays `running` forever.
4. `scripts/playlist-handoff.mjs:60-71` — upload-root containment pushes to
   `warnings`, so `valid` stays true and exit is 0; the check is also skipped
   when `SHOWRUNNER_UPLOAD_ROOTS` is unset, and `resolve()` without
   `realpathSync()` lets a symlink escape.

### P2 (landed in the same wave where cheap)

5. `branding-inventory.ts:189,267` — serial `spawnSync('ffprobe')` per video per
   listing call.
6. `branding-service.ts:138-171` — approval hash not verified against
   `sourcePath`.
7. `branding-service.ts:161-165` — missing optimistic-concurrency fence when
   `expectedUpdatedAt` is absent.
8. `branding-service.ts:192-209` — non-atomic batch validation.
9. `branding-service.ts:253-299` — per-entry `platform`/`handles` overridden by
   a hard-coded `--handle @aimvshow`.
10. `finalize/+server.ts:71-83,172-192` — submitted `finalReview` may differ
    from the persisted one and is written as approval evidence; JSON writes are
    non-atomic. **Fixed:** a differing review is `409 final_review_stale`, a
    missing saved review is `409 final_review_not_persisted`, and both JSON
    artifacts are written temp+rename.
11. `final-wheel/latest/+server.ts:32` — returns a `handoffPath` without an
    existence check.
12. `research-validation.ts:54` — TTL cache never evicts.
13. `/api/branding/research/+server.ts:8-23` — no `confirm` attestation and no
    length bound, unlike the MCP twin.
14. `scripts/playlist-handoff.mjs:110` — `import.meta.url === file://${argv[1]}`
    silently skips `main()` when the path contains spaces.
15. `showrunner-live.ts:41-56` — unreadable storage state is swallowed as
    "auth required" instead of a loud config failure.

## Disposition

The P0/P1 items are fixed in this wave; the cheap P2 items land with them.
The remainder is ticketed in the roadmap rather than silently deferred.

## CI supply-chain gate (fixed in the same wave)

The first PR run failed `Quality` on `pnpm audit --audit-level=high`:
43 advisories, 9 high, all pre-existing on `dev`.

Patched: `undici` override 8.10.2 → 8.12.4, `@modelcontextprotocol/sdk`
1.31.0 → 1.32.0, `zod` 4.4.3 → 4.6.6 (plus a global `zod` override for the
vitest-pool-workers dev tree), and `body-parser` override 2.3.0 → 2.4.0.
`pnpm audit --audit-level=high` now exits 0 (23 low/moderate remain).
Worker tests (36), unit (458), MCP (24), Playwright (46) and build all pass
on the bumped tree.
