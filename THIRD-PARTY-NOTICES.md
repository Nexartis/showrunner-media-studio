<!-- SPDX-License-Identifier: MIT -->
# Third-Party Notices

**AIMVS Showrunner Media Studio** is licensed under the [MIT License](./LICENSE). It builds upon open-source software and bundled typography whose copyright and license notices are summarized below.

## Bundled Typography (`static/fonts/`)
- Fonts stored under `static/fonts/` are licensed under the **SIL Open Font License 1.1** (`LICENSES/OFL-1.1.txt` and `static/fonts/licenses/`).

## Runtime & Core Dependencies
- **SvelteKit & Svelte** — MIT License
- **Node.js** (portable runtime bundled in self-contained desktop archives) — MIT License / Node.js License
- **Deno** (desktop WebView wrapper) — MIT License
- **Drizzle ORM & better-sqlite3** — Apache-2.0 / MIT License
- **sharp / libvips** — Apache-2.0 / LGPL-3.0-or-later (per upstream prebuilds)
- **Model Context Protocol TypeScript SDK (`@modelcontextprotocol/sdk`)** — MIT License
- **Yjs & y-websocket** — MIT License
- **devalue** — MIT License
- **Zod** — MIT License

## External System Tools (Not Bundled)
- **FFmpeg / FFprobe** — Invoked externally from `PATH` (or `MEDIA_STUDIO_FFMPEG_PATH` / `MEDIA_STUDIO_FFPROBE_PATH`). FFmpeg is subject to its own LGPL/GPL build license.
