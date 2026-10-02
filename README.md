# The AI Music Video Show Media Studio

The Media Studio is the local-first CubiCube production sidecar for The AI
Music Video Show. Its first complete workflow turns a rights-cleared creative
brief into an approved, broadcast-ready channel bumper with durable cost,
provenance, quality-control, and approval evidence.

Status: on `dev` at `4d72dfd`. Partner proof workstation, not a portfolio SKU. Registry publish stays refused until a real RIC roundtrip.

## Product boundary

The Studio owns creative projects, provider-generation requests, candidate
versions, local media custody, finishing, review, and execution receipts. It
does not own identity, Registry content truth, Showrunner programming,
BroadcastCubi schedules, Kraken membership, or playback evidence.

The approved handoff is:

`Media Studio → RIC/Registry → Showrunner Assets → HLS → BroadcastCubi`

## Runtime

- Local sidecar: `http://127.0.0.1:5176`
- Development UI/API: `https://studio-dev.musicvideoshow.ai`
- Development asset broker: `https://studio-assets-dev.musicvideoshow.ai`
- Production hostname reserved, not deployed: `studio.musicvideoshow.ai`

See:

- [Architecture](docs/architecture/media-studio-v1.md)
- [Bumper product contract](docs/product/bumper-workflow-v1.md)
- [Version 1 acceptance contract](docs/delivery/v1-acceptance-contract.md)
- [Architecture decision](docs/decisions/ADR-001-media-studio-boundaries.md)
- [Media Studio 2.0 and MCP production architecture](docs/architecture/media-studio-2.0.md)

## Local MCP production adapter

`pnpm mcp` exposes the Studio control plane over MCP. Set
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

## Desktop Application & Installation

The desktop workstation is powered by Deno Desktop Native with Apple Silicon
VideoToolbox hardware acceleration and an embedded native reverse proxy (port 5180).

- Build branding & app icons: `pnpm run build:icons`
- Install desktop application: `pnpm run desktop:install`
- Launch via CLI: `showrunner-studio` (installed to `~/.local/bin/showrunner-studio`)
- Supported protocol schemes: `showrunner://` and `aimvs://`
- Uninstall desktop application: `pnpm run desktop:uninstall` (add `--purge` to clear runtime caches)
- Native desktop test suite: `pnpm run test:desktop`
