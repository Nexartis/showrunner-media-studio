# AGENTS.md — musicvideoshow-media-studio

<!-- Hand-curated, non-inferable context only (PER-REPO-MEMORY-CONTRACT).
     Keep under ~100 lines. Machine-checkable rules belong in gates, not prose.
     Nearest AGENTS.md wins; repo rules may only ADD to workspace law. -->

## What this repo is

- The local-first CubiCube production sidecar and broadcast compilation
  workstation for The AI Music Video Show (AIMVS). It takes a rights-cleared
  creative brief to an approved, broadcast-ready master with durable cost,
  provenance, QC, and approval evidence.
- Product owner: `tony-nexartis`. Lifecycle: `production` (`we_own_prod: true`).
- Boundary: the Studio owns creative projects, generation requests, candidate
  versions, local media custody, finishing, review and execution receipts. It
  does **not** own identity, Registry content truth, Showrunner programming,
  BroadcastCubi schedules, Kraken membership or playback evidence. The approved
  handoff is `Media Studio → RIC/Registry → Showrunner Assets → HLS → BroadcastCubi`.
- Surfaces: SvelteKit web app + four Workers (`wrangler{,.generation,.assets,.quality}.jsonc`;
  the quality Worker is container-image based and needs Docker to deploy locally),
  plus an MCP control plane (`pnpm mcp`) and a Deno desktop sidecar (`desktop/`).

## Commands (non-inferable)

- install: `pnpm install --frozen-lockfile`
- test:unit: `pnpm run test:unit`
- test:e2e: `pnpm run test:e2e`
- validate: `pnpm run validate`
- config guard: `pnpm run config:verify` (D1 isolation + Worker-manifest parity; the prod deploy gate is `pnpm run config:verify:deploy`)
- local doctor: `pnpm run doctor:local` (needs the dev server up on 5173 or 5176)
- desktop package: `pnpm run desktop:package:plan` (compose only) · `pnpm run desktop:package:mac` (sign → notarize → staple → assess) · `--sign-only` proves the signing leg and is NEVER a release

## Non-obvious contracts

- **Design tokens are law.** `src/lib/styles/tokens.css` is the only palette and
  shape vocabulary; operator surfaces must not add raw hex. `node scripts/design-token-gate.mjs`
  pins the current per-component raw-hex count and refuses any increase.
- **Station nav chrome lives once**, in `src/app.css` (`.operator-nav-switcher` /
  `.nav-switch-btn`). Never redefine those classes inside a component — a scoped
  override re-fragments the palette so the same control looks different per station.
- **Media containment is one boundary.** `src/lib/server/media-boundary.ts` defines
  which files the sidecar may read or write. Intake roots come from
  `MEDIA_STUDIO_SOURCE_ROOTS_JSON` (absolute paths). Without a configured root,
  rendering stays visibly locked rather than falling back to a broad path.
- **Never claim evidence the code did not produce.** No fabricated receipts, trust
  tiers, latency figures or "verified"/"live" badges over static data. A trust
  badge must read a real field; a "queued" action must not render as "done".
- **Desktop signing is delegated.** `desktop/package/build-dmg.sh` builds and
  stages only; every sign/notarize/staple decision is the house seam
  (`nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs`). Never add a parallel
  codesign path, never an ad-hoc fallback for a distributable artifact.
  Runbook: `docs/operations/macos-distribution.md`.
- **The desktop bundle carries its own Studio.** The DMG ships a self-contained
  Node runtime (`Contents/Resources/StudioRuntime`, assembled by
  `scripts/desktop-runtime.mjs`); `hooks.server.ts` boots the local control plane
  only when `MEDIA_STUDIO_DESKTOP_RUNTIME=1`, so the Workers build is untouched.
  Native addons stay external in the node build (`ssr.external`), and the node
  binary must carry `allow-jit` or hardened runtime kills it at launch.
- **Fonts:** the UI `Inter` face is `static/fonts/fonts-ui.css`; the burned-in
  caption/overlay catalog is `static/fonts/fonts.css` (`BL <Family>`). Both must be
  linked from `src/app.html` or the finishing preview will not match the render.

## License

- Proprietary, All Rights Reserved. Every tracked file must be licensed
  (SPDX header or REUSE.toml declaration). Run `node scripts/license-gate.mjs`.
- Do not add third-party code without a documented license + NOTICE update.

## PR rules

- Open one PR to `dev` and keep it merge-ready.
- Under the Operator’s authority, authors may merge their own independently
  reviewed PRs where GitHub permits. Verify the target branch and pin the
  merge to the reviewed SHA with `--match-head-commit` or the equivalent
  API condition. Recheck changes since review before merging.
- Keep required checks, GitHub approvals, branch protections and release
  gates intact. Independent engineering review cannot supply a required
  GitHub approval. Never use `--admin` or bypass repository controls.

## Pointers

- Docs: `docs/` · Decisions: `docs/decisions/` · Architecture: `docs/architecture/media-studio-2.0.md`
- Readme contract: `README.md` (runtime origins, MCP env, product boundary)
