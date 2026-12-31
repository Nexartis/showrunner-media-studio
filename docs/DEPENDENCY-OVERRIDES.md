<!-- SPDX-License-Identifier: MIT -->

# Dependency overrides

## WebSocket support for local Worker tools

The security override `ws@>=8.0.0 <8.23.4` selects `8.23.4` for older 8.x requests. The Miniflare versions used by Wrangler and the Worker test pool both pin `ws` to `8.21.0`. The previous resolution of `8.23.0` failed the required dependency audit.

Remove this override once both toolchains resolve a supported `ws` patch without it. Regenerate the lockfile with the pinned pnpm version and confirm the dependency audit, Worker contracts and startup checks still pass.
