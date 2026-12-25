#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Nexartis, LLC. All rights reserved.
#
# Showrunner Media Studio — signed + notarized DMG builder for the Deno desktop shell.
#
# SIGNING IS DELEGATED, NEVER REINVENTED. Every codesign / notarytool / stapler /
# spctl decision runs through the house seam
# `nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs` (inside-out nested signing,
# hardened runtime, secure timestamp, doctrine-pinned entitlements, classified
# refusal at each step). There is no ad-hoc fallback here: a missing identity or
# credential is a loud refusal, never a quietly-degraded artifact.
#
# Owner surfaces (do not fork them):
#   skill    nexartis-ozzydev/mcp/skills/apple-signing/SKILL.md
#   runbook  nexartis-ozzydev/docs/operations/MACOS-SIGNING-NOTARIZATION.md
#   seam     nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs
#   repo doc docs/operations/macos-distribution.md
#
# usage: desktop/package/build-dmg.sh [--plan] [--sign-only]
#   --plan       compose and print the plan + precondition status; execute
#                NOTHING (no build, no sign) — usable with no credentials yet
#   --sign-only  build + Developer ID sign + verify, SKIP notarization and
#                stapling. The artifact is NOT DISTRIBUTABLE (macOS Gatekeeper
#                refuses an un-notarized Developer ID app on another Mac); this
#                mode exists only to prove the signing leg while the notary
#                credential or the Apple Developer Program agreement is blocked.
#                It prints a loud NOT DISTRIBUTABLE banner and exits 0.
#
# Preconditions (all fail LOUD; never a silent default):
#   APPLE_SIGNING_IDENTITY   Developer ID Application identity name
#   APPLE_NOTARY_PROFILE     notarytool keychain profile (required unless --sign-only/--plan)
#   OZZYDEV_WORKSPACE_ROOT or CUBICLE_WORKSPACE   the cubicle root
#
# exit: 0 ok · 2 usage · 3 classified refusal
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_DIR="$(cd "${DESKTOP_DIR}/.." && pwd)"
WORKSPACE_ROOT="${OZZYDEV_WORKSPACE_ROOT:-${CUBICLE_WORKSPACE:-}}"
APPLE_SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:-${APPLE_CODESIGN_IDENTITY:-}}"
APPLE_NOTARY_PROFILE="${APPLE_NOTARY_PROFILE:-${APPLE_NOTARY_KEYCHAIN_PROFILE:-}}"

APP_NAME="Showrunner-MediaStudio"
APP_SLUG="showrunner-media-studio"
APP="${DESKTOP_DIR}/${APP_NAME}.app"
ENTITLEMENTS="${SCRIPT_DIR}/entitlements.plist"
SIGN_TOOL="${WORKSPACE_ROOT:+${WORKSPACE_ROOT}/nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs}"
DIST_DIR="${DESKTOP_DIR}/dist"
RELEASE_DIST_DIR="${REPO_DIR}/dist/macos"

PLAN=0
SIGN_ONLY=0
[ "$#" -le 1 ] || { echo "build-dmg: expected one mode" >&2; exit 2; }
case "${1:-}" in
	--plan) PLAN=1 ;;
	--sign-only) SIGN_ONLY=1 ;;
	'') ;;
	*) printf 'build-dmg: usage: build-dmg.sh [--plan] [--sign-only]\n' >&2; exit 2 ;;
esac

refuse() {
	printf 'build-dmg: %s: %s\n' "$1" "$2" >&2
	if [ -n "${3:-}" ]; then printf '  remedy: %s\n' "$3" >&2; fi
	exit 3
}

VERSION="$(cd "${REPO_DIR}" && node -p "require('./package.json').version" 2>/dev/null || printf '0.0.0')"
DMG="${DIST_DIR}/${APP_NAME}-${VERSION}.dmg"
RECEIPT="${DIST_DIR}/${APP_NAME}-${VERSION}.receipt.json"
RELEASE_VERSIONED_DMG="${RELEASE_DIST_DIR}/${APP_SLUG}-${VERSION}-macos-arm64.dmg"
RELEASE_STABLE_DMG="${RELEASE_DIST_DIR}/${APP_SLUG}-macos-arm64.dmg"
if [ "${SIGN_ONLY}" = 1 ]; then
	DMG="${DIST_DIR}/${APP_NAME}-${VERSION}.sign-only.dmg"
	RECEIPT="${DIST_DIR}/${APP_NAME}-${VERSION}.sign-only.receipt.json"
fi

# --- the plan: printed BEFORE any precondition refusal ----------------------
# `--plan` must work on exactly the machine that has no certificate yet.
status_of() { if [ -n "${1:-}" ]; then printf 'set'; else printf 'UNSET'; fi; }
tool_status="absent"
[ -n "${SIGN_TOOL}" ] && [ -f "${SIGN_TOOL}" ] && tool_status="present"

ent_status="absent"
[ -f "${ENTITLEMENTS}" ] && ent_status="present"
deno_status="absent"
command -v deno >/dev/null 2>&1 && deno_status="present"

cat <<PLAN
build-dmg plan (${APP_NAME} ${VERSION})
  workspace        ${WORKSPACE_ROOT:-<unresolved>}
  signing identity APPLE_SIGNING_IDENTITY=$(status_of "${APPLE_SIGNING_IDENTITY:-}")
  notary profile   APPLE_NOTARY_PROFILE=$(status_of "${APPLE_NOTARY_PROFILE:-}")
  entitlements     ${ENTITLEMENTS} [${ent_status}]
  sign seam        ${SIGN_TOOL} [${tool_status}]
  deno             [${deno_status}]
  mode             $( [ "${SIGN_ONLY}" = "1" ] && printf '%s' 'sign-only (NOT DISTRIBUTABLE)' || printf '%s' 'sign + notarize + staple' )

  1. build a fresh bundle and delegate runtime signing to the workspace signer
  2. artifact-sign --artifact ${APP} --identity "\$APPLE_SIGNING_IDENTITY"
       --entitlements ${ENTITLEMENTS} --notarize --keychain-profile "\$APPLE_NOTARY_PROFILE" --staple
  3. xcrun stapler validate ${APP}               (staple readback, not an exit-code inference)
  4. hdiutil create -volname "${APP_NAME}" -srcfolder <stage> -format UDZO ${DMG}
  5. artifact-sign --artifact ${DMG} --identity "\$APPLE_SIGNING_IDENTITY"
       --notarize --keychain-profile "\$APPLE_NOTARY_PROFILE" --staple
  6. xcrun stapler validate ${DMG}               (staple readback)
  7. spctl --assess --type open --context context:primary-signature -vvv ${DMG}   (Gatekeeper readback)
  8. shasum -a 256 ${DMG}                        (deploy-evidence digest)
  9. write ${RECEIPT}                            (machine-readable distribution evidence)
PLAN

if [ "${PLAN}" = "1" ]; then
	printf '\nbuild-dmg: --plan only; nothing was built, signed, notarized, or written.\n'
	exit 0
fi

# Check every prerequisite before touching a build or a previous release.
[ -f "${SIGN_TOOL}" ] || refuse "ms_package_sign_tool_absent" "Set OZZYDEV_WORKSPACE_ROOT to the workspace containing the signing tool."
[ -f "${ENTITLEMENTS}" ] || refuse "ms_package_entitlements_absent" "Missing app entitlements"
[ -n "${APPLE_SIGNING_IDENTITY}" ] || refuse "ms_package_signing_identity_unset" "A Developer ID Application identity is required."
[[ "${APPLE_SIGNING_IDENTITY}" =~ ^Developer\ ID\ Application:\ .+\ \([A-Z0-9]{10}\)$ ]] || \
	refuse "ms_package_signing_identity_invalid" "Expected the full Developer ID Application identity and team."
MODE=distribution
NOTARIZE=1
if [ "${SIGN_ONLY}" = 1 ]; then
	NOTARIZE=0
	MODE=sign-only
else
	[ -n "${APPLE_NOTARY_PROFILE}" ] || refuse "ms_package_notary_profile_unset" "A notary keychain profile is required."
	for output in "${RELEASE_VERSIONED_DMG}" "${RELEASE_VERSIONED_DMG}.sha256"; do
		[ ! -e "$output" ] && [ ! -L "$output" ] || refuse "ms_package_release_exists" "Preserve existing versioned release files."
	done
fi
for output in "${DMG}" "${RECEIPT}"; do
	[ ! -e "$output" ] && [ ! -L "$output" ] || refuse "ms_package_release_exists" "Preserve existing artifacts and receipts."
done
command -v deno >/dev/null 2>&1 || refuse "ms_package_deno_absent" "deno is not on PATH"

sign_artifact() {
	local artifact="$1" mode="$2" entitlements="$3"
	local args=(--artifact "$artifact" --identity "${APPLE_SIGNING_IDENTITY}" --entitlements "$entitlements" --json)
	if [ "$mode" = distribution ]; then
		args+=(--notarize --keychain-profile "${APPLE_NOTARY_PROFILE}" --staple)
	fi
	node "${SIGN_TOOL}" "${args[@]}" | node "${REPO_DIR}/scripts/verify-macos-signing.mjs" "$artifact" "${APPLE_SIGNING_IDENTITY}" "$mode"
}

# --- 1. build the .app through the EXISTING repo task -----------------------
# The bundle is gitignored and commonly already on disk. Signing a stale bundle
# whose build step was a no-op is the success-shaped-stale-artifact class, so
# the builder requires a fresh output location before signing.
[ ! -e "${APP}" ] && [ ! -L "${APP}" ] || refuse "ms_package_app_exists" "Use a clean packaging checkout to preserve the previous app."
printf '\n== app icons & deno desktop build ==\n'
(cd "${REPO_DIR}" && node scripts/build-icons.mjs)
(cd "${DESKTOP_DIR}" && deno task build)
if [ ! -d "${APP}" ]; then
	refuse "ms_package_app_absent" "expected bundle was not produced: ${APP}"
fi

# `deno desktop` stamps a generic 1.0 and generic bundle metadata into Info.plist.
# Ensure distributable DMGs match scripts/install-desktop.sh (icon, display name,
# bundle ID, version, and showrunner:// + aimvs:// protocol handlers).
mkdir -p "${APP}/Contents/Resources"
if [ -f "${DESKTOP_DIR}/AppIcon.icns" ]; then
	cp -f "${DESKTOP_DIR}/AppIcon.icns" "${APP}/Contents/Resources/AppIcon.icns"
fi
if [ -f "${REPO_DIR}/static/assets/app-icon-1024.png" ]; then
	cp -f "${REPO_DIR}/static/assets/app-icon-1024.png" "${APP}/Contents/Resources/AppIcon.png"
fi
NUM_VERSION="${VERSION%%-*}"
PLIST="${APP}/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${NUM_VERSION}" "${PLIST}"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${NUM_VERSION}" "${PLIST}"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Showrunner Media Studio" "${PLIST}" 2>/dev/null || \
	/usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string Showrunner Media Studio" "${PLIST}"
/usr/libexec/PlistBuddy -c "Set :CFBundleIconFile AppIcon" "${PLIST}" 2>/dev/null || \
	/usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string AppIcon" "${PLIST}"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.nexartis.showrunner-media-studio" "${PLIST}" 2>/dev/null || \
	/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.nexartis.showrunner-media-studio" "${PLIST}"
/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "${PLIST}" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "${PLIST}"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "${PLIST}"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string com.nexartis.showrunner-media-studio.protocol" "${PLIST}"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "${PLIST}"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string showrunner" "${PLIST}"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:1 string aimvs" "${PLIST}"
/usr/libexec/PlistBuddy -c "Set :NSNetworkVolumesUsageDescription 'Showrunner Media Studio reads and renders broadcast video libraries stored on your mounted NAS or network shares.'" "${PLIST}" 2>/dev/null || \
	/usr/libexec/PlistBuddy -c "Add :NSNetworkVolumesUsageDescription string 'Showrunner Media Studio reads and renders broadcast video libraries stored on your mounted NAS or network shares.'" "${PLIST}"
/usr/libexec/PlistBuddy -c "Set :NSRemovableVolumesUsageDescription 'Showrunner Media Studio reads and renders broadcast video libraries stored on your connected external drives.'" "${PLIST}" 2>/dev/null || \
	/usr/libexec/PlistBuddy -c "Add :NSRemovableVolumesUsageDescription string 'Showrunner Media Studio reads and renders broadcast video libraries stored on your connected external drives.'" "${PLIST}"
/usr/libexec/PlistBuddy -c "Set :NSLocalNetworkUsageDescription 'Showrunner Media Studio connects to local NAS shares and local Showrunner services on your network.'" "${PLIST}" 2>/dev/null || \
	/usr/libexec/PlistBuddy -c "Add :NSLocalNetworkUsageDescription string 'Showrunner Media Studio connects to local NAS shares and local Showrunner services on your network.'" "${PLIST}"
printf 'bundle version & Info.plist configured: %s (repo version %s)\n' "${NUM_VERSION}" "${VERSION}"

# --- 1b. the bundled Studio runtime (self-contained Node server) ------------
# The app must work on a Mac that has never run pnpm: the server, its bundled
# dependencies and the two native addons ship inside the bundle. The tree is a
# Node distribution, not a framework, so it lives under Contents/Resources and
# this script signs every Mach-O inside it explicitly (the house nested-signer
# only walks standard nested-code locations). The notary service scans ALL
# Mach-O in the bundle, so an unsigned addon here would reject the whole app.
printf '\n== bundled studio runtime ==\n'
(cd "${REPO_DIR}" && node scripts/desktop-runtime.mjs --verify)
RUNTIME_SRC="${SCRIPT_DIR}/runtime"
RUNTIME_DEST="${APP}/Contents/Resources/StudioRuntime"
[ -x "${RUNTIME_SRC}/build/index.js" ] || [ -f "${RUNTIME_SRC}/build/index.js" ] || \
	refuse "ms_package_runtime_absent" "scripts/desktop-runtime.mjs produced no build/index.js in ${RUNTIME_SRC}"
mkdir -p "${APP}/Contents/Resources"
rm -rf "${RUNTIME_DEST}"
ditto "${RUNTIME_SRC}" "${RUNTIME_DEST}"
node "${REPO_DIR}/scripts/stage-portable-node.mjs" "${RUNTIME_DEST}/node"
printf 'runtime staged: %s (%s)\n' "${RUNTIME_DEST}" "$(du -sh "${RUNTIME_DEST}" | awk '{print $1}')"

# Every Mach-O in the runtime is signed with the SAME identity, inside-out, with
# the hardened runtime and a secure timestamp. The node binary is a V8 host and
# NEEDS the allow-jit entitlement: hardened runtime without it kills the process
# with SIGTRAP at startup (measured: exit 133). The native addons get none.
# Resources is outside the automatic nested-code walk. Delegate every binary
# separately, granting JIT only to the portable Node executable.
STAGE="$(mktemp -d)"
trap 'rm -rf "${STAGE}"' EXIT
EMPTY_PLIST="${STAGE}/empty.plist"
printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' '<plist version="1.0"><dict/></plist>' > "$EMPTY_PLIST"
node_signed=0
find "${RUNTIME_DEST}" -type f -print0 > "${STAGE}/runtime-files"
while IFS= read -r -d '' candidate; do
	kind="$(file -b "$candidate")"
	if [[ "$kind" = *Mach-O* ]]; then
		if [ "$candidate" = "${RUNTIME_DEST}/node" ]; then
			sign_artifact "$candidate" sign-only "${ENTITLEMENTS}"
			node_signed=1
		else
			sign_artifact "$candidate" sign-only "$EMPTY_PLIST"
		fi
	fi
done < "${STAGE}/runtime-files"
[ "${node_signed}" = 1 ] || refuse "ms_package_runtime_unsigned" "Portable Node executable missing."

sign_artifact "${APP}" "$MODE" "${ENTITLEMENTS}"
mkdir -p "${DIST_DIR}" "${STAGE}/image"
ditto "${APP}" "${STAGE}/image/${APP_NAME}.app"
ln -s /Applications "${STAGE}/image/Applications"
hdiutil create -volname "${APP_NAME}" -srcfolder "${STAGE}/image" -format UDZO "${DMG}"
sign_artifact "${DMG}" "$MODE" "$EMPTY_PLIST"

DIGEST="$(shasum -a 256 "${DMG}" | awk '{print $1}')"
BYTES="$(stat -f%z "${DMG}")"
printf '\n== artifact digest ==\n%s  %s\n' "${DIGEST}" "${DMG}"

node - "${RECEIPT}" "${VERSION}" "${APPLE_SIGNING_IDENTITY}" "${DIGEST}" "${BYTES}" "${DMG}" "${NOTARIZE}" "developer-id" <<'JSON'
const [, , out, version, identity, sha, bytes, artifact, notarize, signMode] = process.argv;
const fs = require('node:fs');
const notarized = notarize === '1';
fs.writeFileSync(out, JSON.stringify({
  schema: 'showrunner-media-studio-distribution/v1',
  artifact: require('node:path').basename(artifact),
  version,
  identity,
  dmg_sha256: sha,
  dmg_bytes: Number(bytes),
  signed: signMode === 'developer-id',
  notarized,
  stapled: notarized,
  distributable: notarized,
  ...(notarized
    ? {
        staple_readback: 'xcrun stapler validate (app + dmg)',
        gatekeeper_readback: 'spctl --assess --type open (accepted)'
      }
    : {
        refusal: 'notarization_skipped_sign_only',
        remedy: 'Set APPLE_SIGNING_IDENTITY and APPLE_NOTARY_PROFILE for a signed & notarized DMG'
      }),
  recordedAt: new Date().toISOString()
}, null, 2) + '\n');
JSON

if [ "${NOTARIZE}" = "0" ]; then
	printf '\nbuild-dmg: NOT DISTRIBUTABLE. Signing check only. %s\n' "${DMG}"
	exit 0
fi

# Only a fully verified distribution gets release filenames.
mkdir -p "${RELEASE_DIST_DIR}"
for dest in "${RELEASE_VERSIONED_DMG}" "${RELEASE_STABLE_DMG}"; do
	cp "${DMG}" "${STAGE}/release.dmg"
	[ "$(shasum -a 256 "${STAGE}/release.dmg" | awk '{print $1}')" = "$DIGEST" ] || refuse "ms_package_copy_mismatch" "Copied image digest changed."
	mv "${STAGE}/release.dmg" "$dest"
	printf '%s  %s\n' "$DIGEST" "$(basename "$dest")" > "${STAGE}/release.sha256"
	mv "${STAGE}/release.sha256" "${dest}.sha256"
done

printf '\nbuild-dmg: verified distribution %s. Receipt %s\n' "${DMG}" "${RECEIPT}"
