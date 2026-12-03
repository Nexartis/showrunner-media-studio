<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# App 1 Purification & Single-Source Core Sync Status

- **Updated:** 2026-12-03
- **Branch:** `chore/app1-purify-and-sync-media-core` (targeting `feat/media-studio-refactor-train`)
- **Core Source of Truth:** `Nexartis/nexartis-media-core@2d27fa9`
- **App 2 Reference Verification:** `Nexartis/dj-squircle-studio@afb0f84` (Wave 5.1 rehearsal)
- **Architecture Baseline:** [TARGET-ARCHITECTURE-dual-desktop-apps.md](./TARGET-ARCHITECTURE-dual-desktop-apps.md)

---

## 1. Completed in This Purification Pass

1. **Single-Source Core Sync (`packages/*`):**
   Synced the 5 hardened shared core packages from `Nexartis/nexartis-media-core@2d27fa9` into `packages/`:
   - `packages/desktop-shell` (added `worker-lifecycle.ts`, updated `index.ts`)
   - `packages/media-engine` (added `encoded-assembly.ts`, `finishing-recipes.ts`, `mastering-windows.ts`, updated `index.ts`)
   - `packages/media-generation` (added `catalog-refresh.ts`, `local-toolbox-contracts.ts`, `realtime.ts`, updated `index.ts`)
   - `packages/media-timeline` (added `layer-review.ts`, updated `index.ts`)
   - `packages/platform-ports` (added `release-chain.ts`, `single-flight.ts`, updated `index.ts`)
   - `packages/signal-core` left completely untouched (App 1 / SIGNAL-specific).
2. **Superseded Archive Removal:**
   Removed `docs/workspace-handoffs/solunaria-pipeline-review/` (69 files, 27,421 lines of archived Solunaria patches, runbooks, and experimental scripts), now superseded and verified in `Nexartis/dj-squircle-studio@afb0f84`.

---

## 2. Quarantined `dj-mix` Surface Audit (Retained Intentionally)

Per [TARGET-ARCHITECTURE-dual-desktop-apps.md §6.3](./TARGET-ARCHITECTURE-dual-desktop-apps.md), the `dj-mix` surface remains quarantined and passing in App 1 until Phase 2 extraction completes. A full static and reference audit confirms that **every module in the quarantined surface is actively coupled** to App 1 production code, verification gates, or unit test suites — none of it can be deleted cleanly without untangling shared App 1 imports first.

### Quarantined Inventory

| Layer                    | Paths                                                                                                                                                                                         |                      Count                       |
| :----------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------: |
| Domain modules           | `src/lib/dj-mix/*.ts`                                                                                                                                                                         |                     25 files                     |
| Server services          | `src/lib/server/dj-mix-*.ts`                                                                                                                                                                  |                     14 files                     |
| HTTP API & motion routes | `src/routes/api/local/dj-mix/**`, `src/routes/dj-mix-motion/+page.svelte`                                                                                                                     | 19 files (16 API endpoints + 2 helpers + 1 page) |
| Studio UI components     | `src/lib/components/studio/DjMix*.svelte`, `dj-mix-editor.ts`, `TrackVisualRecipePanel.svelte`, `ProductionClipTiming.svelte`, `picture-keyframe-edit.ts`                                     |                     11 files                     |
| MCP server & renderers   | `mcp/{dj-mix-encoded-assembly,dj-mix-production-graph,dj-mix-render-chunks,native-dj-mix-render}.ts` + 29 `media_dj_mix_*` tools in `mcp/{protocol,media-studio}.ts` + `skills/aimvs-dj-mix/` |           4 dedicated files + 29 tools           |
| Proof scripts & tests    | `scripts/dj-mix-{proof,visual-proof}.ts`, `tests/unit/*dj-mix*.test.ts`, `e2e/dj-mix-workspace.spec.ts`                                                                                       |     2 scripts + 45 unit suites + 1 e2e spec      |

### Exact Remaining Coupling Boundaries (6 Blockers to Full Removal)

1. **Showrunner Delivery, DID Gate & Final Review:**
   - `src/lib/server/showrunner-delivery/did-gate.ts` and `src/lib/server/showrunner-delivery/dj-sets-delivery.ts` import `compileRegistrySharesFile` and `DeliverableSplitSheet` from `src/lib/dj-mix/split-sheet-export.ts`.
   - `src/routes/final-review/+page.server.ts` hardwires `deliverRoute: '/api/local/dj-mix/deliver'` and `submitRoute: '/api/local/dj-mix/submit'` (asserted in `tests/unit/final-review-render.test.ts`). AIMVS-native `/api/local/delivery/{deliver,submit}` endpoints do not exist yet.
2. **Broadcast Compilation & Programming Scripts (`scripts/dj-sets-*`):**
   - `scripts/dj-sets-build-compilations.mts` and `scripts/dj-sets-feasibility.mjs` import `src/lib/dj-mix/assembly.ts`.
   - `scripts/dj-sets-build-compilations-v2.mts` and `scripts/dj-sets-program.mts` import `src/lib/dj-mix/compilation-fit.ts` and `src/lib/dj-mix/threads.ts`.
   - Covered by cross-cutting unit tests (`tests/unit/compilation-fit.test.ts`, `tests/unit/dj-sets-*.test.ts`, `tests/unit/video-did-binding-gate.test.ts`).
3. **Library Connector & Audio Analysis Endpoints:**
   - `src/lib/server/library-connector.ts` imports `musicalContextSchema` from `src/lib/dj-mix/provenance.ts` and visual recipe helpers from `src/lib/dj-mix/visual-recipe.ts`.
   - `src/lib/server/audio-analysis/{detail,service}.ts` import `src/lib/dj-mix/{audio-detail,audio-features}.ts`.
   - `src/routes/api/local/audio-analysis/{+server,detail/+server}.ts` call `createDjMixDraftService` / `DjMixDraftError` from `src/lib/server/dj-mix-drafts.ts`.
4. **Cross-Kind Draft Revision Fencing (`/api/local/drafts`):**
   - `src/routes/api/local/drafts/+server.ts` imports `DJ_MIX_DRAFT_SCHEMA` from `src/lib/dj-mix/contracts.ts` to block unversioned overwrites of DJ-mix drafts (verified by `tests/unit/draft-kind-conflict.test.ts`).
5. **Desktop Runtime Smoke Check & Design Token Gate:**
   - `scripts/desktop-runtime.mjs` probes `POST /api/local/dj-mix` during `--verify`.
   - `scripts/design-token-gate.mjs` enforces zero-violation entries for all 7 `DjMix*.svelte` components and `src/routes/dj-mix-motion/+page.svelte`.
6. **App 1 Shell & Unified MCP Contract:**
   - `src/lib/components/studio/ShowrunnerMediaStudio.svelte` and `src/lib/components/studio/CommandPalette.svelte` mount the quarantined `'dj-mix'` station (`DjMixWorkspace.svelte`) and track `djMixDraftState`.
   - `mcp/protocol.ts` and `mcp/media-studio.ts` register 29 `media_dj_mix_*` tools verified by 8 `tests/unit/mcp-dj-mix*.test.ts` suites.

---

## 3. Ordered Extraction Checklist (Next Purification Wave)

Complete these steps in order before deleting `DjMixWorkspace.svelte` and the quarantined `dj-mix` tree:

1. **Relocate broadcast-shared primitives:** Move `split-sheet-export.ts`, `assembly.ts`, `compilation-fit.ts`, `threads.ts`, and `musicalContextSchema` out of `src/lib/dj-mix/` into `@nexartis/platform-ports` / `src/lib/broadcast-wheel/` and update App 1 callers (`did-gate.ts`, `dj-sets-delivery.ts`, `library-connector.ts`, `scripts/dj-sets-*`).
2. **Decouple Station 5 / Final Review delivery:** Introduce AIMVS-native `/api/local/delivery/{deliver,submit}` routes and migrate `src/routes/final-review/+page.server.ts` and `tests/unit/final-review-render.test.ts`.
3. **Decouple runtime & CI gates:** Switch `scripts/desktop-runtime.mjs --verify` to probe an App 1 native endpoint (`/api/local/drafts` or `/api/local/show-compiler/state`) and remove `DjMix*` entries from `scripts/design-token-gate.mjs`.
4. **Retire App 2 surface from App 1:** Once `Nexartis/dj-squircle-studio` reaches full parity on the 29 `media_dj_mix_*` tools and Video DJ Set Editor, remove the quarantined `dj-mix` UI, routes, services, MCP handlers, and tests in a dedicated PR with explicit `## Deletion Dispositions`.
