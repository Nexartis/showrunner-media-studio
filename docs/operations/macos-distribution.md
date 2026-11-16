<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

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
export CUBICLE_WORKSPACE=/Users/tony/Documents/aimvc-automation
export APPLE_SIGNING_IDENTITY="Developer ID Application: Tony Rose (H74PYNU4D9)"
export APPLE_NOTARY_PROFILE=cubicle-os-notary

pnpm run desktop:package:plan    # compose + print; executes nothing
pnpm run desktop:package:mac     # build → sign → notarize → staple → assess
```

`--sign-only` builds, signs and produces a signed DMG but skips notarization.
It prints a loud `NOT DISTRIBUTABLE` banner and exits 0; it exists so the
signing leg stays provable while a notary credential or the Apple Developer
Program agreement is blocked. It is never a release path.

Artifacts land in `desktop/dist/` (gitignored):

- `Showrunner-MediaStudio-<version>.dmg` — the distributable
- `Showrunner-MediaStudio-<version>.receipt.json` — schema
  `showrunner-media-studio-distribution/v1`: digest, bytes, identity, and
  `signed`/`notarized`/`stapled`/`distributable` booleans plus the refusal and
  remedy when a leg was skipped

## Credentials are account-level, per-app is just a rebuild

The Developer ID identity and the notary profile are account-scoped and stable.
A new version changes only the artifact: rebuild, re-run the same command. The
identity string (`Developer ID Application: Tony Rose (H74PYNU4D9)`, team
`H74PYNU4D9`) is the same one Cubicle OS uses; the notary profile is
`cubicle-os-notary` (App Store Connect key `G5SFN325KS`, issuer
`f685772b-c237-4854-ac4e-b31c9fab8281`).

Never regenerate the signing key to "fix" a certificate: the certificate binds
to the key that produced the CSR. A new CSR from the SAME key is fine.

## Measured state, 2026-11-15

| Leg | Result |
| --- | --- |
| `security find-identity -v -p codesigning` | 1 valid: `Developer ID Application: Tony Rose (H74PYNU4D9)` |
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
APPLE_NOTARY_PROFILE=cubicle-os-notary pnpm run desktop:package:mac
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
| `staple_failed` / `spctl_rejected` (seam) | ticket not issued, or Gatekeeper refuses the shape | staple only `.app`/`.pkg`/`.dmg`; assess with the shape-correct `--type` |

## Windows and Linux

macOS is one lane. Windows is Azure Trusted Signing (Authenticode on
`.exe`/`.msi`, `pnpm run desktop:install:win` is the install path, not a signing
path); Linux is GPG detached signatures plus packaging. Neither has a
Gatekeeper analogue and neither is covered by a green macOS staple.
