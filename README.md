<!-- SPDX-License-Identifier: MIT -->
<p align="center">
  <a href="https://nexartis.github.io/showrunner-media-studio/">
    <img src="./site/assets/hero-banner.png" alt="AIMVS Showrunner Media Studio — MIT Broadcast Curation and Show-Wheel Studio" width="100%" />
  </a>
</p>

# AIMVS Showrunner Media Studio

<p>
  <a href="https://nexartis.github.io/showrunner-media-studio/"><strong>Website &amp; Interactive Showcase</strong></a> ·
  <a href="https://github.com/Nexartis/showrunner-media-studio/releases/latest"><strong>Latest downloads</strong></a> ·
  <a href="https://nexartis.github.io/open-creator-studio/"><strong>Open Creator Studio</strong></a> ·
  <a href="https://nexartis.ai"><strong>Nexartis Cognition</strong></a>
</p>

**AIMVS Showrunner Media Studio** is a free, MIT-licensed, cross-platform desktop & cloud media studio for **macOS (Apple Silicon)**, **Linux / Omarchy (ARM64 & x86_64)**, and **Windows 11** — built for **Showrunner Core Cubi v2** and the **Open Commercial Media Ecosystem (OCME)**.

Connect to any Showrunner Cubi v2 site with **1-Click Ephemeral AEAD Browser Pairing** (or Sentinel passwordless magic-code login), monitor creator deliveries & research signals, brand & QC clips with hardware-accelerated FFmpeg (`drawtext`, `VideoToolbox`, `VA-API`, `NVENC`), assemble 24/7 HLS Show Wheels with exact **100-unit and 10,000-bps split sheets**, and publish directly via **RIC Gateway v4.2**.

## Highlights

- **1-Click AEAD Pairing & Multi-Showrunner Connection:**
  - Pair directly from your Showrunner Cubi v2's `/showrunner/studio` page (`http://127.0.0.1:5180/?pair=1#...` or bundled `:5191`) with ephemeral AES-256-GCM handoff (key stays strictly in `#fragment`), or sign in with Sentinel magic-code auth.
  - Supports custom Showrunner Cubi v2 domains via 1-click pairing or `SHOWRUNNER_ALLOWED_ORIGINS` without modifying source code.
- **Showrunner Inbox, Downloads & Branding Pipeline:**
  - Auto-discovery of accessible Showrunners & OCME sources, resumable delivery monitoring, frame-accurate branding overlays, Master QC, and direct branded variant publishing.
- **24/7 Show Compiler & DJ Mix / HLS Wheel Publishing:**
  - Deterministic show compilation, beat/energy transitions, loudness normalization, 100-unit and 10,000-bps split sheets, and end-to-end Showrunner Wheel publishing + channel scheduling.
- **Local SQLite WAL Control Plane + Deno Desktop Gateway:**
  - Zero-cloud-secrets local workstation mode (`127.0.0.1:5176` / desktop `:5180` / bundled app `:5191`), local MCP server (`pnpm run mcp` & `/api/mcp`), and optional Cloudflare Workers deployment targets (`wrangler*.jsonc`).

## Binary Downloads (macOS, Linux / Omarchy & Windows 11)

Prebuilt, checksum-verified downloads are published on [**GitHub Releases**](https://github.com/Nexartis/showrunner-media-studio/releases/latest) — no Node.js or pnpm required for the binary bundles:

| Platform                     | Asset                                        | Install                                                                                 |
| ---------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------- |
| **macOS (Apple Silicon)**    | [Check release assets](https://github.com/Nexartis/showrunner-media-studio/releases/latest) | The v1.1.0 installer follows signing and Apple notarization. |
| **Windows 11 (x64)**         | `showrunner-media-studio-win32-x64.zip`      | Unzip & run `Showrunner-Media-Studio.cmd` or `.\install.ps1` (`uninstall.ps1` included) |
| **Linux / Omarchy (ARM64)**  | `showrunner-media-studio-linux-arm64.tar.gz` | Extract & run `./install.sh` (includes portable Node.js runtime)                        |
| **Linux / Omarchy (x86_64)** | `showrunner-media-studio-linux-x64.tar.gz`   | Extract & run `./install.sh` (includes portable Node.js runtime)                        |
| **Arch Linux / Omarchy**     | `PKGBUILD`                                   | Build locally with `makepkg -si`                                                        |
| **Complete Source Code**     | `showrunner-media-studio-source.zip`         | Reproducible MIT-audited source snapshot                                                |
| **Checksums**                | `SHA256SUMS.txt`                             | Verify downloads with `sha256sum --ignore-missing -c SHA256SUMS.txt`                                     |

### Linux / Omarchy desktop requirements

WebKitGTK needs GStreamer’s `autoaudiosink` to display Studio reliably and
`scaletempo` for playback speed changes. On Arch or Omarchy, install
`gst-plugins-good` alongside `webkit2gtk-4.1`, `gtk3` and `ffmpeg`. On Debian
or Ubuntu use `gstreamer1.0-plugins-good` and `gstreamer1.0-tools`.

For a blank window, run `showrunner-studio --status` from the same session.
Verify both elements with `gst-inspect-1.0 autoaudiosink` and
`gst-inspect-1.0 scaletempo`, then relaunch Studio.

For Linux ARM64 package builds, use Deno 2.9.9 with `pnpm run package:linux`.
The QuickJS output from 2.9.10 overlapped writable memory on a 16 KiB host.
When changing the toolchain, update the builder and release matrix together.
Check the extracted archive with
`node scripts/verify-linux-arm64.mjs --portable <bundle>/bin` and launch the
same archive on native 4 KiB and 16 KiB hosts before distribution.

### 1-Command Binary Install on Linux / Omarchy

```bash
tar -xzf showrunner-media-studio-linux-arm64.tar.gz   # or showrunner-media-studio-linux-x64.tar.gz
cd Showrunner-MediaStudio-*-linux-*
./install.sh --site-url https://your-showrunner-domain.example
```

## Quick Start (From Source)

### Prerequisites

- **Node.js** `>= 22.19.0` and **pnpm** `10+`
- **FFmpeg / FFprobe** on `PATH` (with `drawtext` / `libfreetype` support; on macOS use `brew install ffmpeg-full`)
- **Optional:** **Deno** `v2.x` (for native WebView desktop builds & `pnpm run test:desktop`)

Copy `.env.example` to `.env` if you want to customize local ports, `SHOWRUNNER_ALLOWED_ORIGINS`, or FFmpeg binary paths.

### Turnkey Install (macOS & Linux / Omarchy)

```bash
./install-studio.sh --site-url https://your-showrunner-domain.example
```

### Run from Source (Zero Cloud Secrets Required)

```bash
pnpm install
pnpm run dev
# Opens at http://127.0.0.1:5176
```

### Pairing with Showrunner Cubi v2

1. **1-Click AEAD Browser Pairing (Recommended):** Launch AIMVS Showrunner Media Studio (bundled app `http://127.0.0.1:5191`, desktop `http://127.0.0.1:5180`, or local dev server), open **`/showrunner/studio`** on your Showrunner Cubi v2 site, and click **1-Click Pair Desktop Studio**. Your Showrunner mints a single-use AES-256-GCM handoff (60-second mint TTL, 5-minute acceptance window) whose key stays strictly in the URL `#fragment`, then Media Studio verifies the origin and stores the session owner-only (`0600`).
2. **In-App Sentinel Magic-Code Login:** Click **Connect Showrunner** inside Media Studio, enter your email and Showrunner URL (custom domains supported), and confirm the login link.

### Co-Drive and Nexartis AI Gateway

Co-Drive uses Nexartis AI Gateway for text chat on a provisioned workstation. An explicitly saved provider always wins. With no gateway settings, existing direct API keys keep their first-run priority. On a clean offline workstation the gateway shows **Setup required** and local commands remain available.

**Provision a workstation**

1. Use a private Gen AI v1 host with an AI binding, service-token authentication, a tenant, a named gateway and a pinned Workers AI text model. The host must advertise `gen-ai-sse/v1` and `strict_stream_model` through authenticated discovery. Supply the Gen AI service token only to the server process. Keep platform administration credentials separate.
2. Set the five server-side `GEN_AI_*` values shown in `.env.example` in the provisioning process. Use the Gen AI host origin or its `/api/gen-ai/v1` prefix. HTTPS is required except for loopback development. Use `MEDIA_STUDIO_AGENT_OS_DIR` to target the running Studio's data directory, such as `$HOME/Library/Application Support/Showrunner Media Studio` for a bundled Mac installation. Source runs default to `.media-studio`.
3. Run `pnpm codrive:provision`. This sends a small synthetic inference request. After a complete response, the command writes an owner-only `.env.nexartis-codrive` JSON profile and prints the invocation ID. Use `--replace` to rotate an existing profile. A failed probe leaves the previous profile intact. Alternatively supply all five settings directly to Studio's server environment. Any nonempty gateway setting selects environment configuration as a whole.
4. Reload a Studio build containing the gateway provider. Under **Co-Drive → Switch AI** or **Connect AI**, select **Nexartis AI Gateway** if another provider was previously saved. **Test connection** performs fresh discovery and inference. A configured badge indicates settings are present. For a hosted deployment, verify the invocation ID against the named gateway's own trace before claiming traversal.

**Data and actions**

The gateway receives text from the current turn and up to seven recent exchanges on the same route in this process. Live Context adds the active station. Local receipts, approvals, tools and file contents stay out of the request. Exact quick commands run through Studio's local Director. A failed chat request stops without retrying another provider. Choose **Local Director** in Settings to return to offline operation.

**Integration tests**

Run `pnpm exec vitest run tests/unit/nexartis-gateway.test.ts` for the protocol and provider tests. To exercise provisioning, the Gen AI cube and the desktop and mobile browser flows, set `GEN_AI_REPO_DIR` to the compatible Gen AI checkout and run `pnpm test:codrive:gateway` with port 5176 free. The test creates a temporary profile and a loopback server. Only the upstream Workers AI binding is simulated.

### Verification & Packaging

```bash
pnpm run audit:oss             # Verify MIT SPDX headers, zero secrets, zero personal paths
pnpm run license:check         # Verify REUSE / MIT license conformance
pnpm run check                 # svelte-kit sync + svelte-check + worker tsc
pnpm run lint                  # ESLint across repository
pnpm run test:unit             # Vitest unit suite
pnpm run test:worker           # Cloudflare Worker contract suite
pnpm run test:desktop          # Deno desktop server & security tests
pnpm run desktop:runtime       # Build & verify self-contained StudioRuntime
pnpm run package:source-zip    # Build reproducible MIT source ZIP
```

## Contributing & License

We welcome pull requests! See [CONTRIBUTING.md](./CONTRIBUTING.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [SECURITY.md](./SECURITY.md).

Licensed under the [MIT License](./LICENSE). Bundled typography in `static/fonts/` and `site/fonts/` is licensed under SIL OFL-1.1 (see [`static/fonts/README.md`](./static/fonts/README.md)). See [NOTICE](./NOTICE) and [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
