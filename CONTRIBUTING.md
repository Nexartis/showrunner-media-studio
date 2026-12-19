<!-- SPDX-License-Identifier: MIT -->
# Contributing to AIMVS Showrunner Media Studio

We welcome pull requests, bug reports, packaging improvements, and new broadcast/curation workflows!

## Local Development (Zero Cloud Secrets Required)

1. Fork and clone the repository.
2. Check prerequisites: **Node.js `>= 22.19.0`**, **pnpm `10+`**, **FFmpeg / FFprobe** (with `drawtext` support for branding overlays), and optional **Deno `v2.x`** for desktop shell builds/tests.
3. Install dependencies from the public npm registry:
   ```bash
   pnpm install
   ```
4. Copy `.env.example` if you want to customize local ports or FFmpeg paths, then start the local studio:
   ```bash
   pnpm run dev
   # Opens at http://127.0.0.1:5176
   ```
5. Make your changes with `// SPDX-License-Identifier: MIT` (or `<!-- SPDX-License-Identifier: MIT -->` for Svelte/Markdown) on new source files.

## Verification Gates Before Opening a PR

```bash
pnpm run audit:oss
pnpm run license:check
pnpm run security:secrets
pnpm run check
pnpm run lint
pnpm run test:unit
pnpm run test:worker
pnpm run test:desktop
pnpm run desktop:runtime
```

## License

By contributing, you agree that your contributions will be licensed under the MIT License in [LICENSE](./LICENSE).
