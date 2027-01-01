<!-- SPDX-License-Identifier: MIT -->

# macOS distribution — Showrunner Media Studio desktop

Status: current, 2026-11-15. Owner: product engineering. Scope: turning
`desktop/Showrunner-MediaStudio.app` into a signed, notarized, stapled DMG a
different Mac can install.

## Owners (do not fork them)

| Surface | Path | Role |
| --- | --- | --- |
| Skill | `nexartis-ozzydev/mcp/skills/apple-signing/SKILL.md` | measured lessons, refusal remedies |
| Runbook | `nexartis-ozzydev/docs/operations/MACOS-SIGNING-NOTARIZATION.md` | credential ceremony, entitlements doctrine, stapling boundary |
| Signer | `nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs` | sign → verify → notarize → staple → `spctl`, classified refusal per step |
| This repo's seam | `desktop/package/build-dmg.sh` | build, delegate signing, DMG stage, verify, receipt |
| Entitlements | `desktop/package/entitlements.plist` | `com.apple.security.cs.allow-jit` only (Deno V8) |

The Media Studio adds no signing logic of its own: every `codesign`,
`notarytool`, `stapler` and `spctl` decision is the house seam's. The script
only builds the bundle, stages the DMG, and reads the result back.

## Run it

```sh
export OZZYDEV_WORKSPACE_ROOT="<workspace containing nexartis-ozzydev>"
export APPLE_SIGNING_IDENTITY="Developer ID Application: <Your Name> (<APPLE_TEAM_ID>)"
export APPLE_NOTARY_PROFILE="<your-notarytool-keychain-profile>"

pnpm run desktop:package:plan
pnpm run package:macos
```

Use a clean packaging checkout with the shared signing tool and a Developer ID
Application identity. The build refuses to replace an existing app or versioned
image. It verifies the signing tool’s JSON response for every runtime binary, the app
and the disk image. Both distribution artifacts require successful notarization,
staple validation and Gatekeeper assessment before the release copies are written.

`bash desktop/package/build-dmg.sh --sign-only` writes a separate
`.sign-only.dmg` and receipt under `desktop/dist`. These files are for internal
verification only. This mode never updates `dist/macos`. A hosted runner without
the house signing tools and identity must stop before producing a release image.

The full distribution build writes these files under `desktop/dist`.

- `Showrunner-MediaStudio-<version>.dmg` — the distributable
- `Showrunner-MediaStudio-<version>.receipt.json` — schema
  `showrunner-media-studio-distribution/v1`: digest, bytes, identity, and
  `signed`/`notarized`/`stapled`/`distributable` booleans plus the refusal and
  remedy when a leg was skipped

## Local development installation

`pnpm run desktop:install:mac` builds and stages the local bundle before replacing
its installed name. It refuses replacement while an executable inside that exact
bundle is running. Close it normally, then rerun installation. The new bundle is
prepared on the destination volume; rename replacement preserves the prior bundle
at the printed `.backup-…` path and restores it if the final rename fails. This is
not a crash-atomic directory exchange; retain the backup until the new app works.

Set `OZZYDEV_WORKSPACE_ROOT` to the cubicle root before local installation (the
house convention also accepts `CUBICLE_WORKSPACE`). The installer requires the
canonical `nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs` there. After its final
Info.plist/icon edits, it delegates an explicit `--ad-hoc --json` reseal to that
signer, then requires deep/strict signature verification before replacement.
This repairs the Deno build's signature, which those edits invalidate. Signing
failure leaves the prior installed bundle untouched. Receipts stay outside the
sealed app under `.media-studio/install-receipts/` in the source checkout.
No account credentials, notarization or distribution claim are part of this
local mode; distributable packages still use the Developer ID/notary lane below.

The generated CLI's `--stop` and the uninstaller signal only reverified executable
paths contained in the exact installed bundle. They do not match arbitrary
`laufey_webview`, Deno or desktop command names. A process inventory failure or a
stop timeout refuses the operation. Uninstall archives the stopped bundle at its
printed `.uninstalled-…` path; explicit `--purge` still removes runtime caches/state.
The launcher passes the installed source workspace through LaunchServices using
`--env CUBICLE_WORKSPACE=…`; an explicit `MEDIA_STUDIO_ORIGIN` is forwarded with
its own `--env`. Quoted argument arrays preserve paths and app arguments. This
avoids treating Finder's working directory as the checkout or losing an explicit
local Studio origin. Local installation does not establish Developer ID signing
or notarization.

## The app carries its own Studio runtime

A signed shell is useless on a Mac that has never run pnpm. The DMG therefore
ships the Studio itself:

- `scripts/desktop-runtime.mjs` builds the **adapter-node** shape
  (`STUDIO_ADAPTER=node`, selected in `studio.config.ts`) with `ssr.noExternal`
  so every JS dependency is bundled, then assembles
  `desktop/package/runtime/` = `build/` + `static/fonts` + a flat `node_modules`
  holding only the two native addons kept external (`sharp`, `better-sqlite3`,
  plus their resolvable deps). `--verify` boots it and proves
  `/api/health` **and** a SQLite-backed local route.
- `desktop/package/build-dmg.sh` stages that tree at
  `Contents/Resources/StudioRuntime`, copies `node` beside it, and signs **every
  Mach-O** in it with the Developer ID identity. The node binary gets the
  `allow-jit` entitlement: hardened runtime without it kills V8 at startup
  (SIGTRAP, exit 133 — measured).
- `desktop/src/runtime.ts` starts the shipped runtime on
  `127.0.0.1:5191` (data in `~/Library/Application Support/Showrunner Media
  Studio`) when no local Studio answers, and stops it on quit. A dev server on
  5173/5176 still wins, so developers keep their HMR workflow.
- The local control plane is initialised **in the server** for this shape:
  `src/lib/server/local-sqlite/runtime-host.ts` (the single option home, also
  used by the Vite dev plugin) is called from `hooks.server.ts` only when
  `MEDIA_STUDIO_DESKTOP_RUNTIME=1`, so the deployed Workers build is untouched.

`ffmpeg`/`ffprobe` remain host tools, selected with
`MEDIA_STUDIO_FFMPEG_PATH` / `MEDIA_STUDIO_FFPROBE_PATH`. Text overlays require
an FFmpeg build with the `drawtext` filter. On macOS, `brew install ffmpeg-full`
provides the required font libraries; it is keg-only, so select
`$(brew --prefix ffmpeg-full)/bin/ffmpeg` and its adjacent `ffprobe` explicitly
or prepend that directory to PATH. The plain Homebrew `ffmpeg` bottle may omit
`drawtext`. CI installs the full formula on macOS and verifies the filter and
probe on both macOS and Linux before rendering tests.

Missing executables or filters produce a render failure. Hardware encoder
availability is a separate capability; choose software encoding explicitly when
appropriate. Software encoding still requires working media tools.

## Credentials are account-level, per-app is just a rebuild

The Developer ID identity and the notary profile are account-scoped and stable.
A new version changes only the artifact: rebuild, re-run the same command with your
configured `APPLE_SIGNING_IDENTITY` (`Developer ID Application: <Team Name> (<APPLE_TEAM_ID>)`)
and `APPLE_NOTARY_PROFILE` (`xcrun notarytool store-credentials`).

Never regenerate the signing key to "fix" a certificate: the certificate binds
to the key that produced the CSR. A new CSR from the SAME key is fine.

## Measured state, 2026-11-15

| Leg | Result |
| --- | --- |
| `security find-identity -v -p codesigning` | Verified with valid `Developer ID Application: <Team Name> (<APPLE_TEAM_ID>)` |
| App sign (inside-out, hardened runtime, timestamp, allow-jit) | ok — nested `libruntime.dylib` and `laufey_webview` signed, `codesign --verify --strict` valid, satisfies its Designated Requirement |
| Entitlements readback | exactly `com.apple.security.cs.allow-jit` |
| DMG (UDZO, app + `/Applications` symlink) | built, signed, `codesign --verify --strict` valid |
| DMG digest (sign-only run) | `a92a6cbe7a57a9d1b224f1396b6d5ea01bc49182415acadd73536dd8a70d8933` |
| Notarization | **BLOCKED — operator gate.** `notarytool` answers HTTP 403: "A required agreement is missing or has expired." Reproduced with both the keychain profile and the `.p8` trio, so it is the account, not the credential. |
| `spctl --assess` | `rejected / source=Unnotarized Developer ID` — the correct consequence of the step above, not a signing defect |
| Staple | not attempted (nothing to staple without a notary ticket) |

### The one remaining action (operator, account authority)

Accept the Apple Developer Program License Agreement — App Store Connect →
**Business** → **Agreements** (the banner is also shown on the account home).
Accepting is the account holder's act; no CLI path exists. Then:

```sh
APPLE_NOTARY_PROFILE="$APPLE_NOTARY_PROFILE" pnpm run desktop:package:mac
```

Notarization typically takes a few minutes; the script submits both the `.app`
archive and the `.dmg` and validates both staples. A green run ends with
`spctl --assess … accepted / source=Notarized Developer ID` and
`distributable: true` in the receipt.

## Refusals this script can raise

| Code | Meaning | Remedy |
| --- | --- | --- |
| `ms_package_workspace_unresolved` / `_absent` / `_too_broad` | `CUBICLE_WORKSPACE` unset, missing, or a home/root path | export the absolute cubicle root |
| `ms_package_signing_identity_unset` | no `APPLE_SIGNING_IDENTITY` | import/verify the Developer ID cert; there is no ad-hoc fallback |
| `ms_package_notary_profile_unset` | no `APPLE_NOTARY_PROFILE` and not `--sign-only` | `xcrun notarytool store-credentials` |
| `ms_package_sign_tool_absent` | workspace root has no `nexartis-ozzydev` clone | clone it; this script will not invent a parallel signing path |
| `ms_package_deno_absent` | `deno` not on PATH | `env-doctor` skill |
| `ms_package_app_absent` | the build produced no bundle | read the `deno task build` output above it |
| `notarization_rejected` (seam) | notary HTTP failure — 403 agreement, invalid identity class, or rejected content | read the seam's message; the 403 case is the account gate above |
| `desktop_runtime_native_absent` | a native addon is missing from the checkout | `pnpm install --frozen-lockfile` |
| `desktop_runtime_verify_failed` | the assembled runtime answers health but not a local route | the control plane never opened; check `MEDIA_STUDIO_DESKTOP_RUNTIME` and the font dir |
| `ms_package_runtime_absent` | the runtime stage produced no `build/index.js` | read the `desktop-runtime` output above it |
| `staple_failed` / `spctl_rejected` (seam) | ticket not issued, or Gatekeeper refuses the shape | staple only `.app`/`.pkg`/`.dmg`; assess with the shape-correct `--type` |

## Windows and Linux

macOS is one lane. Windows is Azure Trusted Signing (Authenticode on
`.exe`/`.msi`, `pnpm run desktop:install:win` is the install path, not a signing
path); Linux is detached signatures plus packaging. Neither has a Gatekeeper
analogue and neither is covered by a green macOS staple.

### Detached Linux signing, provenance staging, and immutable promotion

`.github/workflows/release.yml` strictly separates immutable staging
(`stage-linux-release`, `contents: read`, `id-token: write`,
`attestations: write`) from public GitHub Release promotion
(`publish-release`, `contents: write`, `actions: read`, `id-token: write`,
`attestations: write`):

- **Stage (immutable signed artifacts, never publishes):** push a `v*` tag or
  dispatch `.github/workflows/release.yml` with all promotion inputs blank.
  Staging fails closed unless `package.json` is strictly greater than the
  protected `1.3.1` baseline and a managed detached signer is configured
  (`LINUX_GPG_PRIVATE_KEY` + `LINUX_GPG_KEY_ID` + `LINUX_GPG_PUBLIC_KEY`, or
  `LINUX_MINISIGN_SECRET_KEY` + `LINUX_MINISIGN_PUBLIC_KEY`). Never generate
  ad-hoc signing keys or overwrite `v1.3.1`. Staging produces
  `staged-linux-release` with exact-bytes checksums (`SHA256SUMS.linux.txt`),
  `linux-staging-manifest.json`, verified detached signatures, and SLSA build
  provenance (`actions/attest-build-provenance`).
- **Promote (zero rebuild, exact qualified bytes only):** after verifying the
  staged pair on native 4 KiB and 16 KiB ARM64 Linux hosts, dispatch
  `.github/workflows/release.yml` with all four required promotion inputs:
  `tag`, `staging_run_id`, `expected_linux_arm64_sha256`, and
  `expected_linux_x64_sha256`. Promotion skips all build jobs, downloads the
  already-qualified immutable artifacts from `staging_run_id`, verifies the
  detached signatures cryptographically against the trusted public key without
  private signing credentials, enforces both pinned SHA-256 digests, verifies
  SLSA provenance via `gh attestation verify`, and publishes the exact bytes.
- Verify two increasing signed staged versions above `1.3.1` locally with
  `node scripts/verify-linux-staging.mjs --verify-pair <dir-vA> <dir-vB> --first-arm64-sha256 <hex> --first-x64-sha256 <hex> --second-arm64-sha256 <hex> --second-x64-sha256 <hex> (--gpg-public-key <pub.asc> | --minisign-public-key <pub>)`.
