# AGENTS.md — musicvideoshow-media-studio

<!-- Hand-curated, non-inferable context only (PER-REPO-MEMORY-CONTRACT).
     Keep under ~100 lines. Machine-checkable rules belong in gates, not prose.
     Nearest AGENTS.md wins; repo rules may only ADD to workspace law. -->

## What this repo is

- <one line: purpose>. Owner: <product owner>. Lifecycle: <experimental|production|deprecated>.

## Commands (non-inferable)

- install: `<command>`
- test:unit: `<command>`
- test:e2e: `<command>`
- validate: `<command>`

## License

- Proprietary, All Rights Reserved. Every tracked file must be licensed
  (SPDX header or REUSE.toml declaration). Run `node scripts/license-gate.mjs`.
- Do not add third-party code without a documented license + NOTICE update.

## PR rules

- One PR to `dev`. Keep it merge-ready. No `--admin`. Never merge your own PR.

## Pointers

- Docs: `docs/` · Decisions: `docs/adr/` (or the workspace ADR log)
