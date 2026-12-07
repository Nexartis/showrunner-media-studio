<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# The AI Music Video Show Media Studio

The Media Studio is the local-first CubiCube production sidecar for The AI
Music Video Show. Its first complete workflow turns a rights-cleared creative
brief into an approved, broadcast-ready channel bumper with durable cost,
provenance, quality-control, and approval evidence.

Status: open pull request
[#44](https://github.com/Nexartis/musicvideoshow-media-studio/pull/44)
(`feat/media-studio-refactor-train` → `dev`). The branch, not a fixed commit,
is the status pin. Partner proof workstation, not a portfolio SKU. Registry
publish stays refused until a real RIC roundtrip.

## Product boundary

The Studio owns creative projects, provider-generation requests, candidate
versions, local media custody, finishing, review, and execution receipts. It
does not own identity, Registry content truth, Showrunner programming,
BroadcastCubi schedules, Kraken membership, or playback evidence.

The approved handoff is:

`Media Studio → RIC/Registry → Showrunner Assets → HLS → BroadcastCubi`

## Runtime

- Local sidecar default: `http://127.0.0.1:5176`
- This DJ workstation: `http://127.0.0.1:5276/?station=dj-mix` (explicit `MEDIA_STUDIO_PORT=5276`)
- Development UI/API: `https://studio-dev.musicvideoshow.ai`
- Development asset broker: `https://studio-assets-dev.musicvideoshow.ai`
- Production hostname reserved, not deployed: `studio.musicvideoshow.ai`.
  Deployment is blocked until a distinct production D1 `database_id` exists;
  see [Deployment configuration guard](#deployment-configuration-guard).

See:

- [Architecture](docs/architecture/media-studio-v1.md)
- [Media Studio 2.0 and MCP production architecture](docs/architecture/media-studio-2.0.md)
- [API surface](docs/architecture/api-surface.md)
- [Bumper product contract](docs/product/bumper-workflow-v1.md)
- [Recorded DJ mix workflow and MCP contract](docs/product/dj-mix-workflow.md)
- [Version 1 acceptance contract](docs/delivery/v1-acceptance-contract.md)
- [Architecture decision](docs/decisions/ADR-001-media-studio-boundaries.md)
- [Weekly broadcast runbook](docs/operations/weekly-broadcast-runbook.md)

## Configuration

Every variable below is read by code in this repository. Blank values fall back
to the documented default. `.env.example` carries the same list with no secret
values. Secrets belong in OS-backed local custody or encrypted Worker secrets;
they never belong in a committed file.

| Variable                           | Read by                        | Default / behaviour                                                                                         |
| ---------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `MEDIA_STUDIO_DB_PATH`             | MCP process, local scripts     | `<cwd>/.media-studio/control-plane.db` — SQLite control plane                                               |
| `MEDIA_STUDIO_BRANDING_DB_PATH`    | sidecar server                 | `<cwd>/.media-studio/branding-reviews.db`                                                                   |
| `MEDIA_STUDIO_BRANDING_HASH_CACHE` | sidecar server                 | `<cwd>/.media-studio/branding-hashes.json`                                                                  |
| `MEDIA_STUDIO_BRANDING_JOBS_ROOT`  | sidecar server                 | `<cwd>/.media-studio/branding-jobs`                                                                         |
| `MEDIA_STUDIO_INCOMING_ROOT`       | sidecar server                 | first non-`static` source root, else `MEDIA_STUDIO_SOURCE_ROOTS_JSON[0]`                                    |
| `MEDIA_STUDIO_LABEL_MANIFEST`      | sidecar server                 | `<root>/_label-manifest.json`, `<root>/label-manifest.json`, then `<cwd>/.media-studio/label-manifest.json` |
| `MEDIA_STUDIO_SOURCE_SHA`          | MCP process                    | git `HEAD` of the working directory; a dirty worktree or a mismatch refuses                                 |
| `SHOWRUNNER_BASE_URL`              | sidecar server, handoff script | `https://musicvideoshow.ai`                                                                                 |
| `SHOWRUNNER_STORAGE_STATE`         | sidecar server                 | unset; a file path or inline JSON Playwright state. `SHOWRUNNER_COOKIE_HEADER` is the alternative           |
| `SHOWRUNNER_UPLOAD_ROOTS`          | `scripts/playlist-handoff.mjs` | unset; colon-separated roots the final wheel must live inside                                               |
| `SIGNAL_RESEARCH_URL`              | sidecar server                 | `http://127.0.0.1:5175`; falls back to `SIGNAL_OZZYDEV_CONSOLE_URL`                                         |
| `SIGNAL_OZZYDEV_CONSOLE_URL`       | sidecar server                 | alias used when `SIGNAL_RESEARCH_URL` is unset                                                              |
| `MEDIA_STUDIO_WEBVIEW_ORIGINS`     | SvelteKit hooks                | empty; comma-separated exact origins. Empty accepts loopback and well-formed `vscode-webview://<uuid>` only |

Also read, and listed in `.env.example`: `MEDIA_STUDIO_SOURCE_ROOTS_JSON`
(absolute intake roots; intake and rendering stay locked without one),
`MEDIA_STUDIO_ARTIFACT_ROOT`, `MEDIA_STUDIO_FFMPEG_PATH`,
`MEDIA_STUDIO_FFPROBE_PATH`, `MEDIA_STUDIO_COMPILATION_FONT_FILE`,
`MEDIA_STUDIO_TENANT_REF`, and the `KRAKEN_*` / `SENTINEL_API_URL` /
`RIC_GATEWAY_URL` / `SEEDANCE_*` deployment settings.

### Deployment configuration guard

`node scripts/config-verify.mjs` parses every `wrangler*.jsonc` with a JSONC
tolerant scanner. The `local` and `dev` environments may share one
`database_id`; a `prod` environment may not:

```bash
node scripts/config-verify.mjs --static      # structural + parity check (CI)
node scripts/config-verify.mjs --env prod    # prod deploy gate, fails closed
```

`pnpm run config:verify` is the static form and runs first in
`validate:foundation`. `pnpm run config:verify:deploy` is the **manual
pre-prod gate**: no deploy script in this repository invokes it, so the
operator must run it and see exit `0` before any production deploy.
The gate exits `3` with class `d1_database_id_shared` while production shares
the development database, so **production deployment is blocked** until a
distinct production database exists. See
[Local maintenance](docs/local-maintenance.md) and the remediation commands in
[the audit record](docs/delivery/studio-independent-audit-2026-11-14.md).

## Local MCP production adapter

`pnpm mcp` exposes the Studio control plane over MCP. Use `tools/list` and `media_capabilities_get` from the running process
to verify its exact tool inventory and source commit. Set
`MEDIA_STUDIO_TENANT_REF` and configure `MEDIA_STUDIO_SOURCE_ROOTS_JSON` as a
JSON array of absolute intake folders. With at least one intake root, the MCP
binds the native compilation renderer; without one, rendering remains visibly
locked. `MEDIA_STUDIO_ARTIFACT_ROOT`, `MEDIA_STUDIO_FFMPEG_PATH`, and
`MEDIA_STUDIO_COMPILATION_FONT_FILE` may override the managed artifact folder,
FFmpeg binary, and bundled Inter label font.

Split-sheet and one-click package tools are identity-locked until the server is
given an authoritative OCME Showrunner membership binding for the authenticated
actor and tenant. Environment variables and local sidecar declarations are not
accepted as identity evidence. Creator email and DID text entered by an operator
remain unverified declarations until a Registry binding is returned. Missing or
mismatched evidence refuses calculation instead of inventing an identity.

The composition tool accepts ordered media segments, optional title/byline
labels, and an optional transition choice for each boundary. It returns the
immutable artifact digest and replays the same artifact for the same identity.
Publication into RIC and Showrunner remains a separate authority-gated step;
the Studio never writes their databases or object stores directly.

The DJ Mix station (`Alt+0`) preserves a single continuous recording as its
master clock. Its MCP tools cover measured audio features, reviewed cue timing,
source-bound Story compilation, Comfy generation, clean-frame continuation,
provenance, revision-fenced placement and verified export. Set
`MEDIA_STUDIO_LIBRARY_URL` to the existing Solunaria local app to resolve exact
track versions and original music context. Generation requires its own explicit
cost authorization; importing or reviewing a recording does not spend credits.

## Desktop Application & Installation

The desktop workstation is powered by Deno Desktop Native with Apple Silicon
VideoToolbox hardware acceleration and an embedded native reverse proxy (port 5180).

- Build branding & app icons: `pnpm run build:icons`
- Install desktop application: `pnpm run desktop:install` (macOS requires the cubicle root and canonical house signer; see [local installation](docs/operations/macos-distribution.md#local-development-installation)).
- Launch via CLI: `showrunner-studio` (installed to `~/.local/bin/showrunner-studio`)
- Supported protocol schemes: `showrunner://` and `aimvs://`
- Uninstall desktop application: `pnpm run desktop:uninstall` (add `--purge` to clear runtime caches)
- Native desktop test suite: `pnpm run test:desktop`

## Commands

```bash
pnpm run dev              # SvelteKit dev server
pnpm run test:unit        # unit suite
pnpm run test:mcp         # MCP tool suite
pnpm run test:e2e         # Playwright
pnpm run validate         # full gate
pnpm run config:verify    # D1/config parity (static)
pnpm run license:check    # SPDX/REUSE coverage
node scripts/license-gate.mjs
```

Validate a final-wheel handoff before a Showrunner operator runs the two MCP
calls. The validator needs the handoff file; it never publishes and needs no
live session:

```bash
pnpm run handoff:validate --handoff compilations/<id>/showrunner-playlist-handoff.json
```
