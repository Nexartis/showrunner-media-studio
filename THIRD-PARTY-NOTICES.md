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
- **@noble/hashes** — MIT License (included below)

## External System Tools (Not Bundled)
- **FFmpeg / FFprobe** — Invoked externally from `PATH` (or `MEDIA_STUDIO_FFMPEG_PATH` / `MEDIA_STUDIO_FFPROBE_PATH`). FFmpeg is subject to its own LGPL/GPL build license.

## @noble/hashes

The MIT License (MIT)

Copyright (c) 2022 Paul Miller (https://paulmillr.com)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the “Software”), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
