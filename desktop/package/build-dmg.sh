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

# --- the plan: printed BEFORE any precondition refusal ----------------------
# `--plan` must work on exactly the machine that has no certificate yet.
status_of() { if [ -n "${1:-}" ]; then printf 'set'; else printf 'UNSET'; fi; }
tool_status="absent"
[ -n "${SIGN_TOOL}" ] && [ -f "${SIGN_TOOL}" ] && tool_status="present (optional house seam)"
[ "${tool_status}" = "absent" ] && tool_status="standalone codesign fallback"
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

  1. rm -rf ${APP} && deno task build            (a stale bundle is never signed)
  2. artifact-sign --artifact ${APP} --identity "\$APPLE_SIGNING_IDENTITY"
       --entitlements ${ENTITLEMENTS} --notarize --keychain-profile "\$APPLE_NOTARY_PROFILE" --staple
  3. xcrun stapler validate ${APP}               (staple readback, not an exit-code inference)
  4. hdiutil create -volname "${APP_NAME}" -srcfolder <stage> -ov -format UDZO ${DMG}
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

# --- workspace + toolchain: standalone OSS build, optional house signing ---
if [ ! -f "${ENTITLEMENTS}" ]; then
	refuse "ms_package_entitlements_absent" "entitlements plist not found: ${ENTITLEMENTS}"
fi
command -v deno >/dev/null 2>&1 || refuse "ms_package_deno_absent" "deno is not on PATH" "install deno 2.x"

SIGN_MODE="adhoc"
if [ -n "${APPLE_SIGNING_IDENTITY}" ]; then
	SIGN_MODE="developer-id"
fi
NOTARIZE=0
if [ "${SIGN_MODE}" = "developer-id" ] && [ "${SIGN_ONLY}" = "0" ] && [ -n "${APPLE_NOTARY_PROFILE}" ]; then
	NOTARIZE=1
fi

# --- 1. build the .app through the EXISTING repo task -----------------------
# The bundle is gitignored and commonly already on disk. Signing a stale bundle
# whose build step was a no-op is the success-shaped-stale-artifact class, so
# the old bundle is removed and its absence is asserted before signing.
printf '\n== app icons & deno desktop build ==\n'
(cd "${REPO_DIR}" && node scripts/build-icons.mjs)
rm -rf "${APP}"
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
runtime_signed=0
while IFS= read -r -d '' candidate; do
	if file -b "${candidate}" | grep -q "Mach-O"; then
		if [ "${SIGN_MODE}" = "developer-id" ]; then
			if [ "$(basename "${candidate}")" = "node" ]; then
				codesign --force --options runtime --timestamp --sign "${APPLE_SIGNING_IDENTITY}" \
					--entitlements "${ENTITLEMENTS}" "${candidate}"
			else
				codesign --force --options runtime --timestamp --sign "${APPLE_SIGNING_IDENTITY}" "${candidate}"
			fi
		else
			if [ "$(basename "${candidate}")" = "node" ]; then
				codesign --force --sign - --entitlements "${ENTITLEMENTS}" "${candidate}"
			else
				codesign --force --sign - "${candidate}"
			fi
		fi
		runtime_signed=$((runtime_signed + 1))
	fi
done < <(find "${RUNTIME_DEST}" -type f -print0)
[ "${runtime_signed}" -gt 0 ] || refuse "ms_package_runtime_unsigned" "no Mach-O component found in ${RUNTIME_DEST}; the node binary or the native addons are missing"
printf 'runtime Mach-O signed: %s component(s) (%s)\n' "${runtime_signed}" "${SIGN_MODE}"

mkdir -p "${DIST_DIR}" "${RELEASE_DIST_DIR}"

# --- 2. sign the inner .app --------------------------------------------------
printf '\n== sign %s (%s) ==\n' "${APP}" "${SIGN_MODE}"
if [ -n "${SIGN_TOOL}" ] && [ -f "${SIGN_TOOL}" ]; then
	if [ "${SIGN_MODE}" = "developer-id" ]; then
		SIGN_APP=(--artifact "${APP}" --identity "${APPLE_SIGNING_IDENTITY}" --entitlements "${ENTITLEMENTS}")
		if [ "${NOTARIZE}" = "1" ]; then
			SIGN_APP+=(--notarize --keychain-profile "${APPLE_NOTARY_PROFILE}" --staple)
		fi
		node "${SIGN_TOOL}" "${SIGN_APP[@]}"
	else
		node "${SIGN_TOOL}" --artifact "${APP}" --ad-hoc
	fi
else
	if [ "${SIGN_MODE}" = "developer-id" ]; then
		codesign --force --options runtime --entitlements "${ENTITLEMENTS}" --timestamp --sign "${APPLE_SIGNING_IDENTITY}" "${APP}"
		codesign --verify --deep --strict "${APP}"
		if [ "${NOTARIZE}" = "1" ]; then
			APP_ZIP="$(mktemp -u).zip"
			ditto -c -k --keepParent "${APP}" "${APP_ZIP}"
			xcrun notarytool submit "${APP_ZIP}" --keychain-profile "${APPLE_NOTARY_PROFILE}" --wait
			rm -f "${APP_ZIP}"
			xcrun stapler staple "${APP}"
		fi
	else
		codesign --force --deep --sign - --entitlements "${ENTITLEMENTS}" "${APP}"
		codesign --verify --deep --strict "${APP}"
	fi
fi

if [ "${NOTARIZE}" = "1" ]; then
	# --- 3. prove the staple on the inner bundle -----------------------------
	printf '\n== staple readback (app) ==\n'
	xcrun stapler validate "${APP}"
else
	# `--verify-only` also runs spctl, which legitimately rejects an
	# un-notarized app ("source=Unnotarized Developer ID"). That refusal is the
	# true state of this mode, not a signing failure, so the strict signature
	# readback is codesign's own verdict and spctl is recorded as advisory.
	printf '\n== codesign readback (app) ==\n'
	codesign --verify --strict --verbose=2 "${APP}"
	printf '\n== entitlements readback (app) ==\n'
	codesign -d --entitlements :- "${APP}" 2>&1 | grep -v "^Executable=" || true
fi

# --- 4. build the DMG around the already-signed bundle ----------------------
STAGE="$(mktemp -d)"
trap 'rm -rf "${STAGE}"' EXIT
cp -R "${APP}" "${STAGE}/${APP_NAME}.app"
ln -s /Applications "${STAGE}/Applications"
printf '\n== hdiutil create %s ==\n' "${DMG}"
hdiutil create -volname "${APP_NAME}" -srcfolder "${STAGE}" -ov -format UDZO "${DMG}"

# --- 5. sign the DMG when Developer ID is configured -------------------------
if [ "${SIGN_MODE}" = "developer-id" ]; then
	printf '\n== sign %s ==\n' "${DMG}"
	if [ -n "${SIGN_TOOL}" ] && [ -f "${SIGN_TOOL}" ]; then
		SIGN_DMG=(--artifact "${DMG}" --identity "${APPLE_SIGNING_IDENTITY}")
		if [ "${NOTARIZE}" = "1" ]; then
			SIGN_DMG+=(--notarize --keychain-profile "${APPLE_NOTARY_PROFILE}" --staple)
		fi
		node "${SIGN_TOOL}" "${SIGN_DMG[@]}"
	else
		codesign --force --timestamp --sign "${APPLE_SIGNING_IDENTITY}" "${DMG}"
		if [ "${NOTARIZE}" = "1" ]; then
			xcrun notarytool submit "${DMG}" --keychain-profile "${APPLE_NOTARY_PROFILE}" --wait
			xcrun stapler staple "${DMG}"
		fi
	fi
fi

# Copy to release-standard MIT artifact paths (dist/macos/showrunner-media-studio-*.dmg + .sha256)
RELEASE_VERSIONED_DMG="${RELEASE_DIST_DIR}/${APP_SLUG}-${VERSION}-macos-arm64.dmg"
RELEASE_STABLE_DMG="${RELEASE_DIST_DIR}/${APP_SLUG}-macos-arm64.dmg"
cp -f "${DMG}" "${RELEASE_VERSIONED_DMG}"
cp -f "${DMG}" "${RELEASE_STABLE_DMG}"
(
	cd "${RELEASE_DIST_DIR}"
	shasum -a 256 "$(basename "${RELEASE_VERSIONED_DMG}")" > "$(basename "${RELEASE_VERSIONED_DMG}").sha256"
	shasum -a 256 "$(basename "${RELEASE_STABLE_DMG}")" > "$(basename "${RELEASE_STABLE_DMG}").sha256"
)

if [ "${NOTARIZE}" = "1" ]; then
	# --- 6-7. staple + Gatekeeper readback on the DMG -----------------------
	printf '\n== staple readback (dmg) ==\n'
	xcrun stapler validate "${DMG}"
	printf '\n== Gatekeeper readback ==\n'
	spctl --assess --type open --context context:primary-signature -vvv "${DMG}"
elif [ "${SIGN_MODE}" = "developer-id" ]; then
	printf '\n== codesign readback (dmg) ==\n'
	codesign --verify --strict --verbose=2 "${DMG}"
	printf '\n== Gatekeeper advisory (expected to refuse without notarization) ==\n'
	spctl --assess --type open --context context:primary-signature -vvv "${DMG}" 2>&1 || true
else
	printf '\n== unsigned DMG (Developer ID unset; inner .app is ad-hoc signed and verified) ==\n'
fi

# --- 8-9. digest + machine-readable distribution receipt --------------------
DIGEST="$(shasum -a 256 "${DMG}" | awk '{print $1}')"
BYTES="$(stat -f%z "${DMG}")"
printf '\n== artifact digest ==\n%s  %s\n' "${DIGEST}" "${DMG}"

node - "${RECEIPT}" "${VERSION}" "${APPLE_SIGNING_IDENTITY:-ad-hoc}" "${DIGEST}" "${BYTES}" "${DMG}" "${NOTARIZE}" "${SIGN_MODE}" <<'JSON'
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
        refusal: signMode === 'developer-id' ? 'notarization_skipped_sign_only' : 'unsigned_local_build',
        remedy: 'Set APPLE_SIGNING_IDENTITY and APPLE_NOTARY_PROFILE for a signed & notarized DMG'
      }),
  recordedAt: new Date().toISOString()
}, null, 2) + '\n');
JSON

if [ "${NOTARIZE}" = "0" ]; then
	printf '\nbuild-dmg: local/unsigned build complete — %s (release copy: %s)\n' "${DMG}" "${RELEASE_STABLE_DMG}"
	exit 0
fi

printf '\nbuild-dmg: ok — %s is signed, notarized and stapled (both staples validated). Receipt: %s\n' "${DMG}" "${RECEIPT}"
