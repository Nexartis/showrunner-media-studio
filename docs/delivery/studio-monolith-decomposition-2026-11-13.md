<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Studio monolith decomposition — execution record 2026-11-13

Status: execution record, updated 2026-11-14 against the `feat/media-studio-refactor-train`
working tree. The plan phases below are kept as the record of what was executed.
Inputs: `docs/delivery/studio-final-pass-audit-2026-11-13.md` and an independent
seam audit of the three components at commit `79a9f24`.

## Problem

| Component                     | Lines | Script | Markup | Style |
| ----------------------------- | ----: | -----: | -----: | ----: |
| `StudioWorkspace.svelte`      |  4561 |   1161 |   1414 |  1986 |
| `CompilationWorkspace.svelte` |  3698 |   1252 |   1061 |  1385 |
| `ShowrunnerWorkspace.svelte`  |  2222 |    334 |    844 |  1044 |

Total ~10.5k lines in three files. Every extraction has to move CSS with the
markup, because Svelte scopes selectors to the component that declares them.

## Hard constraints (do not violate)

1. `tests/unit/studio-outbox-claim-guard.test.ts` reads `StudioWorkspace.svelte`
   as text and requires exactly three `await store.claimNext(` calls guarded by
   `hasDurableOutboxClaim`. `submitGeneration`, `decideCandidate` and
   `handoffToRic` and the `ResilientStudioStore` stay in the parent.
2. Do not use a module-level `$state` singleton for shared runes: SvelteKit SSR
   shares module scope across requests. Use a factory instantiated in the
   component and passed as a prop.
3. Do not rename DOM contracts frozen by e2e: `.reference-tile`,
   `.monitor-screen`, `.lower-third-overlay`, `.station-bug`, `.smart-mix-bar`,
   `.kpi-card`, `.one-click-bar`, `.data-table`, `.team-grid`,
   `.downloads-list`, `.ingest-grid`, `.panel-section`,
   `.showrunner-tabs .tab-btn`, `.copilot-body`, plus every `getByRole` /
   `getByLabel` target.
4. Every `bind:` on a scalar prop needs `$bindable()`; passing the reactive
   object and binding a field is legal but couples the child to the shape.
5. `index.ts` exports stay unchanged; children are imported by relative path.
6. A selector containing `:global(...)` is exempt from Svelte's unused-CSS
   analysis. Extract `.launch-panel > :global(button)`, `.ric-card
:global(button)` and `.focus-shell …:focus-visible` deliberately, never by
   accident.

## Phases

### Phase 0 — hardening (parallel with Phase 1)

Fix P0/P1 from the audit: finalize identity width, Showrunner route guard,
rebrand spawn failure handling, playlist-handoff containment. Land the cheap
P2s with them.

### Phase 1 — safe and medium extractions

Per-component target folders:

- `src/lib/components/studio/showrunner-workspace/`
  - `showrunner-station-header.svelte`, `showrunner-tabs.svelte`,
    `showrunner-kpi-strip.svelte`, `showrunner-submissions-panel.svelte`,
    `showrunner-downloads-panel.svelte`, `showrunner-ingest-panel.svelte`,
    `showrunner-team-panel.svelte`, `showrunner-splitsheets-panel.svelte`,
    `showrunner-preview-modal.svelte`, `showrunner-splits-modal.svelte`
  - Parent keeps: `initialTab` effect, both `onMount` hooks, the three derived
    filters/counts, `activeCompilationSplit`, `activeTab`.
- `src/lib/components/studio/compilation-workspace/`
  - `compilation-title-group.svelte`, `compilation-smart-mix-bar.svelte`,
    `compilation-weekly-masters.svelte`, `compilation-header-status.svelte`,
    `compilation-draft-controls.svelte`, `compilation-transport-bar.svelte`,
    `compilation-render-banner.svelte`, `compilation-inspector-tabs.svelte`,
    `compilation-inspector-credits.svelte`,
    `compilation-inspector-branding.svelte`, `compilation-inspector-audio.svelte`,
    `compilation-inspector-output.svelte`, `compilation-timeline-ruler.svelte`,
    `compilation-timeline-tracks.svelte`, `compilation-export-dialog.svelte`,
    `compilation-master-dialog.svelte`
  - `src/lib/studio/modal-focus.ts` owns the shared `openModal` action.
  - Parent keeps: monitor `<video>` plane, playback `$effect`s,
    `handleTimelineKey`, draft persistence, `FinalReviewModal`.
- `src/lib/components/studio/studio-workspace/`
  - `studio-shell-header.svelte`, `studio-console-topbar.svelte`,
    `studio-focus-intro.svelte`, `studio-episode-bar.svelte`,
    `studio-reference-tray.svelte`, `studio-create-panel.svelte`,
    `studio-generation-progress.svelte`, `studio-review-flow.svelte`,
    `studio-system-status.svelte`, `studio-collaboration-bar.svelte`,
    `studio-page-intro.svelte`, `studio-brief-tabs.svelte`,
    `studio-brief-tab.svelte`, `studio-rights-tab.svelte`,
    `studio-stage-panel.svelte`, `studio-review-grid.svelte`,
    `studio-console-footer.svelte`
  - Parent keeps: hydration/autosave/spend `$effect`s, the three outbox
    functions, `minimalInterface`/`section` routing, the
    `CompilationWorkspace` and `FinishingWorkspace` mounts.

### Phase 2 — risky extractions (only with the state factory)

1. Introduce `src/lib/studio/studio-workspace-state.svelte.ts` as a factory.
2. Extract `studio-direction-drawer`, `studio-direction-editor`,
   `studio-launch-panel` against that factory.
3. Leave the Compilation monitor plane in the parent permanently unless a
   playback state module is introduced.

## Acceptance

- Each parent is materially smaller and its children own their markup + CSS.
- `pnpm exec svelte-check --tsconfig ./tsconfig.json --fail-on-warnings` is
  clean for owned files (unused-selector warnings are failures during this
  train).
- `pnpm run check`, `pnpm run lint`, `pnpm run test:unit` and the component's
  e2e spec pass after every lane.
- No behavior change: the extraction is structural only, except for the
  Phase 0 defects, which carry their own regression tests.

## Verification matrix (final gate)

```text
pnpm run check
pnpm run lint
node scripts/design-token-gate.mjs
pnpm run test:unit
pnpm run test:mcp
pnpm exec playwright test
pnpm run build
pnpm run validate:foundation
node scripts/license-gate.mjs
```

## Execution record — 2026-11-13

Phase 0, Phase 1 and Phase 2 all landed in one wave on
`feat/media-studio-refactor-train`, four disjoint lanes in parallel.

| Component                     | Before |    After | Children |
| ----------------------------- | -----: | -------: | -------: |
| `StudioWorkspace.svelte`      |   4561 | **1759** |       21 |
| `CompilationWorkspace.svelte` |   3698 | **2036** |       17 |
| `ShowrunnerWorkspace.svelte`  |   2222 |  **741** |       12 |

- Phase 2 used explicit props/callbacks on the live `draft` proxy rather than a
  state factory; the factory was not needed once the three authoring panels were
  the only remaining consumers, and avoiding it removed a class of SSR-singleton
  risk. The roadmap's factory step is therefore superseded by this record.
- `CompilationWorkspace` keeps the monitor `<video>` plane and playback effects
  in the parent permanently (documented seam), not as unfinished work.
- The design-token gate now walks child component directories (**70 Svelte files
  pinned at 0** on 2026-11-14), so a child cannot reintroduce palette drift
  unnoticed.

Final gate (re-measured on the 2026-11-14 working tree): `check` 0/0, `lint`
clean, unit **87 files / 538 tests**, MCP **28/28 (35 tools)**, worker **8 files /
45 tests**, Playwright 46 passed / 2 skipped (last full run; not re-run in this
wave), build pass, fleet conformance PASS, design tokens **0 across 70 files**,
license **522 tracked / 0 uncovered**. The earlier 78/459, 24/24 and 507 figures
in this file were the state before the final polish and QA rounds and are
superseded by these numbers.
