<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Media Studio final polish — NDE + NEE — 2026-11-13

> **HISTORICAL BASELINE — SUPERSEDED 2026-11-14.** The counts and verdicts in
> this record were measured during that round and are kept as history. They are
> **not current state**. The current measured baseline and the remaining gaps
> live in [studio-independent-audit-2026-11-14.md](studio-independent-audit-2026-11-14.md).

Final polish round after the QA pass. Four disjoint lanes: NDE operator
surfaces, NDE design system, NDE dual-plane parity, NEE engineering. Every
finding is fixed or refuted with evidence.

## NDE — operator surfaces

- **Router conflict removed.** `window.history.pushState` in
  `ShowrunnerMediaStudio.svelte` (the warning the console emitted) is now
  `$app/navigation` `pushState`/`replaceState`.
- **No full-page reloads on station change.** `CompilationWorkspace`,
  `ShowrunnerWorkspace` and `HomeDashboard` now use `goto(resolve(…))` or the
  `onNavigateStation` callback. The Home → Final Review door stays in the SPA
  and carries `projectId` + `finalReview`.
- **BLUF verdict added where missing.** Branding (`READY FOR FINISHING /
REVIEW IN PROGRESS` + next action), Review (`QUEUE CLEAR / REVIEW REQUIRED /
QUEUE UNAVAILABLE / PROCESSING` + counts), Settings (`SETTINGS READY /
DEGRADED / SAVE FAILED`). Home and Command already answered in 500 ms.
- **Honest badges.** Removed the optimistic green live pulse and the unprobed
  "VideoToolbox accelerated / local-first online" claims from the Showrunner
  header. "Media Studio ready" now requires `ok` plus a real `runtime` and
  `checkedAt`. The five native macOS toggles render unchecked, disabled, with
  `aria-describedby` — this build has no desktop bridge.
- **Honest zeros + disclosed filtering.** Zeros render dimmed but AA-compliant
  (`--color-text-muted`, 6.9:1 on card — not `--color-text-faint` at 3.66:1);
  every filtered list shows "Showing N of M".
- **One primary action per station.** Branding → `Approve validated`; Review →
  `Approve exact master`; Settings → `Save Preferences`; Compilation header →
  `Final review`/`Render demo`. Competing primaries demoted.
- **Unknown station is no longer silent.** `/?station=bogus` renders
  `Unknown station “bogus”. Showing Home.` via the `station-notice` live region.
- **Reduced motion** guards added to Showrunner, Settings, Compilation and the
  media shell; the focus shell already reached children after the QA fix.

## NDE — design system gate

- **The token ratchet now scans the whole UI**: `src/lib/components/**/*.svelte`
  and `src/routes/**/*.svelte`, keyed by repo-relative path — **70 files, 0 raw
  hex**. Previously it only scanned `components/studio/*.svelte` at one level.
- **Boot splash is the single sanctioned inline exception**, and the gate now
  _asserts_ it: every hex literal in `app.html` must equal a declared token
  value and all six must be present. Three drifted values were corrected
  (`#67e8f9 → #38bdf8`, `#27272a → #3f3f46`, `#a78bfa → #c4b5fd`).
- **`--color-text-on-accent`** added as a role token (dark ink on a filled
  accent); `Button.primary` and the Showrunner primary button consume it.
- **Collaboration cursor** no longer hardcodes `#c9ff4a`; it imports the named
  content colour.
- **UI primitives**: focus-visible rings on `Button`/`Card`, `aria-busy` on
  loading, non-colour disabled treatment, reduced-motion guards.
- **Self-test**: `tests/unit/design-token-gate.test.ts` (8 tests) proves the
  ratchet refuses a new hex in a clean file, allows a decrease, enforces the
  zero budget for new files, and detects boot-splash drift.

## NDE — dual-plane parity + doors

- **Parity matrix built** for every wired UI action (compilation, branding,
  showrunner, review, outbox, clip studio, health).
- **Six tools added** over existing service methods: `media_branding_job_list`,
  `media_outbox_list`, `media_outbox_claim`, `media_outbox_transition`,
  `media_review_queue_list`, `media_health_get`. Registered == declared parity
  guard now asserts **35**.
- **Honesty fixes in MCP**: `showrunner_download_batch` no longer fabricates
  `completed/100%/24.5MB/digest`; `showrunner_one_click_package` fails closed
  when identity or render port is unbound.
- **Doors**: all nine stations, `/showrunner`, `/review`, `/studio`,
  `/studio/compilation`, `/studio/showrunner`, `/?project=`, the final-review
  deep link and all 12 palette targets resolve. `/settings` previously **404'd**
  and now redirects to `/?station=settings`; redirects preserve query params.
- **Named gaps, not silent**: intake batch/source and review record/approve need
  `authorizeResolvedPlatformAction` (authority resolver not bound in the MCP
  process); live Showrunner command is an external session; generation
  submit/cancel/recover are provider-bound and deliberately locked.

## NEE — engineering

- **Atomicity**: branding manifest + job records, SRT/ASS generation, token
  pins, desktop `.desktop` entry, icon build outputs, sidecar state, rebrand
  results and weekly manifest now write temp+rename. SQLite paths were already
  transactional.
- **Idempotency**: `branding/rebrand` derives a `requestKey` from the approved
  label set and replays a running/completed job (no second batch). Render and
  finalize were already idempotent by `compilationId`; outbox claim is a CAS.
- **Refusal envelopes canonicalized** to `{ ok:false, error, error_class,
message }` via one `refusalBody` helper; bare-string responses, HTML 500s and
  absolute-path leaks removed. Media-range `416` stays a protocol response.
- **Silent fallbacks**: 16 kept, each with a written reason (derived caches,
  evidence-hiding 404s, log tails); the rest converted to classified refusals.
- **S1 schema↔query**: no drift across local schema v1–v9, D1 migrations
  0001–0010, and the branding SQLite store.
- **Duplicate contracts consolidated**: id-segment validation into one module;
  research-status union single-homed; branding decision enum now imported by
  the MCP schema (was a drifting literal).
- **Script surface**: `run-desktop-tests`, `test-mcp-compilation-flow`,
  `run-showrunner-automation` no longer exit 0 on failure; `local-doctor` gained
  `--json`.
- **Dependencies**: all 19 overrides mirrored in the lockfile; frozen install
  clean. 16 overrides still lack an in-repo CVE rationale — recorded as a
  documentation gap, not a code defect.

## Final gate

```text
pnpm run check                     0 errors, 0 warnings
pnpm run lint                      clean
node scripts/design-token-gate.mjs 0 hex / 70 files + boot-splash 0 drift
pnpm run test:unit                 84 files / 493 tests
pnpm run test:mcp                  28/28 (35 tools, parity-guarded)
pnpm run test:worker               36/36
pnpm run test:desktop              21 passed
pnpm exec playwright test          46 passed, 2 skipped
pnpm run build                     pass
pnpm run test:fleet-conformance    PASS
pnpm run security:audit            exit 0 (no high)
pnpm run security:secrets          PASS (520 files)
node scripts/license-gate.mjs      515 tracked / 0 uncovered
axe station sweep                  9 stations + unknown-station + 4 mobile,
                                   0 violations, 0 overflow
```
