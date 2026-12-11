#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Nexartis, LLC. All rights reserved.
#
# Showrunner Media Studio — self-contained Linux & Omarchy (Arch + Hyprland/Wayland)
# desktop bundle builder.
#
# Produces a self-contained portable archive containing:
#   - Compiled Deno Desktop native binary (`bin/Showrunner-MediaStudio`)
#   - Wayland/Hyprland/Omarchy launcher wrapper (`bin/showrunner-studio`)
#   - Self-contained `StudioRuntime/` (adapter-node server + host `node` binary
#     + Linux native addons `better-sqlite3` & `sharp` + `static/fonts` +
#     `static/assets` + bundled esbuild show-compiler workers)
#   - XDG `.desktop` entry (`StartupWMClass=Showrunner-MediaStudio`,
#     `x-scheme-handler/showrunner;x-scheme-handler/aimvs;`)
#   - `hicolor` application icon
#   - Standalone `install.sh` / `uninstall.sh` (zero repo or pnpm dependency)
#   - Arch Linux / Omarchy `PKGBUILD` recipe for `makepkg -si`
#   - Machine-readable SHA-256 distribution receipt (plus optional minisign sig)
#
# usage: desktop/package/build-linux.sh [--plan]
#   --plan   print the packaging plan + host precondition status; execute NOTHING
#
# Optional signing:
#   MINISIGN_SECRET_KEY   path to minisign secret key (if set, signs the .tar.gz)
#
# exit: 0 ok · 2 usage · 3 classified refusal
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_DIR="$(cd "${DESKTOP_DIR}/.." && pwd)"

APP_NAME="Showrunner-MediaStudio"
SLUG="showrunner-mediastudio"
DIST_DIR="${DESKTOP_DIR}/dist"

PLAN=0
case "${1:-}" in
	--plan) PLAN=1 ;;
	'') ;;
	*) printf 'build-linux: usage: build-linux.sh [--plan]\n' >&2; exit 2 ;;
esac

refuse() {
	printf 'build-linux: %s: %s\n' "$1" "$2" >&2
	if [ -n "${3:-}" ]; then printf '  remedy: %s\n' "$3" >&2; fi
	exit 3
}

VERSION="$(cd "${REPO_DIR}" && node -p "require('./package.json').version" 2>/dev/null || printf '0.0.0')"
HOST_OS="$(uname -s)"
HOST_ARCH="$(uname -m)"
case "${HOST_ARCH}" in
	x86_64|amd64) ARCH="x86_64" ;;
	aarch64|arm64) ARCH="aarch64" ;;
	*) ARCH="${HOST_ARCH}" ;;
esac

BUNDLE_BASE="${APP_NAME}-${VERSION}-linux-${ARCH}"
TARBALL="${DIST_DIR}/${BUNDLE_BASE}.tar.gz"
PKGBUILD_OUT="${DIST_DIR}/PKGBUILD"
RECEIPT="${DIST_DIR}/${BUNDLE_BASE}.receipt.json"

deno_status="absent"; command -v deno >/dev/null 2>&1 && deno_status="present"
node_status="absent"; command -v node >/dev/null 2>&1 && node_status="present"
tar_status="absent"; command -v tar >/dev/null 2>&1 && tar_status="present"
ffmpeg_status="absent"; command -v ffmpeg >/dev/null 2>&1 && ffmpeg_status="present"
minisign_status="absent"; command -v minisign >/dev/null 2>&1 && minisign_status="present"

cat <<PLAN
build-linux plan (${APP_NAME} ${VERSION} · Linux / Omarchy ${ARCH})
  host             ${HOST_OS} (${HOST_ARCH})
  deno             [${deno_status}]
  node             [${node_status}]
  tar              [${tar_status}]
  ffmpeg           [${ffmpeg_status}]
  minisign         [${minisign_status}] (MINISIGN_SECRET_KEY=$([ -n "${MINISIGN_SECRET_KEY:-}" ] && printf 'set' || printf 'UNSET'))
  tarball          ${TARBALL}
  arch pkgbuild    ${PKGBUILD_OUT}
  receipt          ${RECEIPT}

  1. node scripts/build-icons.mjs                  (application icons)
  2. node scripts/desktop-runtime.mjs --verify     (self-contained StudioRuntime + native addons + fonts + assets + workers)
  3. deno task --config desktop/deno.json build:linux
  4. stage self-contained bundle (bin/, StudioRuntime/, node, .desktop, hicolor icon, install.sh, uninstall.sh)
  5. create ${TARBALL} and Arch/Omarchy ${PKGBUILD_OUT}
  6. optional minisign signature when MINISIGN_SECRET_KEY is set
  7. write sha256 + machine-readable receipt ${RECEIPT}
PLAN

if [ "${PLAN}" = "1" ]; then
	printf '\nbuild-linux: --plan only; nothing was built or written.\n'
	exit 0
fi

if [ "${HOST_OS}" != "Linux" ]; then
	refuse "ms_linux_package_host_mismatch" \
		"Linux native addons (better-sqlite3, sharp) and Deno desktop binary must be built on a Linux host (current: ${HOST_OS})" \
		"run 'pnpm run desktop:package:linux' on a Linux or Omarchy machine (or Linux CI runner)"
fi

command -v deno >/dev/null 2>&1 || refuse "ms_linux_deno_absent" "deno is not on PATH" "install deno 2.x (pacman -S deno or curl -fsSL https://deno.land/install.sh | sh)"
command -v node >/dev/null 2>&1 || refuse "ms_linux_node_absent" "node is not on PATH" "install Node.js 22+ (pacman -S nodejs)"
command -v tar >/dev/null 2>&1 || refuse "ms_linux_tar_absent" "tar is not on PATH"

printf '\n== Step 1/5: Generating application icons ==\n'
(cd "${REPO_DIR}" && node scripts/build-icons.mjs)

printf '\n== Step 2/5: Building and verifying bundled StudioRuntime ==\n'
(cd "${REPO_DIR}" && node scripts/desktop-runtime.mjs --verify)

RUNTIME_SRC="${SCRIPT_DIR}/runtime"
[ -f "${RUNTIME_SRC}/build/index.js" ] || \
	refuse "ms_linux_runtime_absent" "scripts/desktop-runtime.mjs produced no build/index.js in ${RUNTIME_SRC}"

printf '\n== Step 3/5: Compiling native Deno Desktop Linux binary ==\n'
rm -rf "${DESKTOP_DIR}/${APP_NAME}"
PAGE_SIZE="$(getconf PAGESIZE 2>/dev/null || echo 4096)"
if [ "${ARCH}" = "aarch64" ] && [ "${PAGE_SIZE}" -gt 4096 ]; then
	echo "[build-linux] Detected ${PAGE_SIZE}-byte ARM64 pages; compiling Deno Desktop with --engine quickjs"
	(cd "${DESKTOP_DIR}" && deno desktop --backend webview --engine quickjs --no-check -o "${APP_NAME}" --allow-net --allow-read --allow-write --allow-env --allow-run main.ts)
else
	(cd "${DESKTOP_DIR}" && deno task build:linux)
fi
[ -e "${DESKTOP_DIR}/${APP_NAME}" ] || \
	refuse "ms_linux_binary_absent" "expected compiled binary/bundle not found: ${DESKTOP_DIR}/${APP_NAME}"

printf '\n== Step 4/5: Staging self-contained Linux / Omarchy bundle ==\n'
STAGE_PARENT="$(mktemp -d)"
trap 'rm -rf "${STAGE_PARENT}"' EXIT
STAGE="${STAGE_PARENT}/${BUNDLE_BASE}"
mkdir -p \
	"${STAGE}/bin" \
	"${STAGE}/share/applications" \
	"${STAGE}/share/icons/hicolor/1024x1024/apps"

if [ -d "${DESKTOP_DIR}/${APP_NAME}" ]; then
	cp -a "${DESKTOP_DIR}/${APP_NAME}/." "${STAGE}/bin/"
else
	cp "${DESKTOP_DIR}/${APP_NAME}" "${STAGE}/bin/${APP_NAME}"
fi
chmod 755 "${STAGE}/bin/${APP_NAME}"

cp -a "${RUNTIME_SRC}" "${STAGE}/StudioRuntime"
node "${REPO_DIR}/scripts/stage-portable-node.mjs" "${STAGE}/StudioRuntime/node"

for doc in LICENSE NOTICE README.md; do
	if [ -f "${REPO_DIR}/${doc}" ]; then
		cp "${REPO_DIR}/${doc}" "${STAGE}/${doc}"
	fi
done

if [ -f "${REPO_DIR}/static/assets/app-icon-1024.png" ]; then
	cp "${REPO_DIR}/static/assets/app-icon-1024.png" "${STAGE}/share/icons/hicolor/1024x1024/apps/${SLUG}.png"
fi

# Launcher wrapper supporting Wayland / Hyprland / Omarchy and protocol URLs
cat <<'LAUNCHER' > "${STAGE}/bin/showrunner-studio"
#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

SELF_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
BIN_DIR="$(cd "$(dirname "${SELF_PATH}")" && pwd)"
ROOT_DIR="$(cd "${BIN_DIR}/.." && pwd)"
APP_BIN="${BIN_DIR}/Showrunner-MediaStudio"

if [ "${1:-}" = "--status" ]; then
	echo "=== Showrunner Media Studio (Linux / Omarchy) ==="
	echo "Install Root: ${ROOT_DIR}"
	echo "Binary:       ${APP_BIN}"
	echo "Runtime:      ${ROOT_DIR}/StudioRuntime"
	if command -v ffmpeg >/dev/null 2>&1; then
		FFMPEG_FILTERS="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
		if grep -q '\bdrawtext\b' <<<"${FFMPEG_FILTERS}"; then
			echo "FFmpeg:       $(command -v ffmpeg) (drawtext OK)"
		else
			echo "FFmpeg:       $(command -v ffmpeg) (WARNING: drawtext filter missing)"
		fi
	else
		echo "FFmpeg:       NOT FOUND (install ffmpeg)"
	fi
	exit 0
elif [ "${1:-}" = "--stop" ]; then
	pkill -f "${APP_BIN}" 2>/dev/null || true
	pkill -f "${ROOT_DIR}/StudioRuntime/build/index.js" 2>/dev/null || true
	exit 0
fi

export MEDIA_STUDIO_RUNTIME_ROOT="${ROOT_DIR}/StudioRuntime"
ENV_FILE="${XDG_CONFIG_HOME:-${HOME}/.config}/showrunner-media-studio/env"
if [ -f "${ENV_FILE}" ] && [ -z "${SHOWRUNNER_BASE_URL:-}" ]; then
	while IFS='=' read -r key val; do
		case "${key}" in
			SHOWRUNNER_BASE_URL)
				val="${val#\'}"
				val="${val%\'}"
				val="${val#\"}"
				val="${val%\"}"
				[ -n "${val}" ] && export SHOWRUNNER_BASE_URL="${val}"
				;;
			SHOWRUNNER_ALLOWED_ORIGINS)
				val="${val#\'}"
				val="${val%\'}"
				val="${val#\"}"
				val="${val%\"}"
				[ -n "${val}" ] && export SHOWRUNNER_ALLOWED_ORIGINS="${val}"
				;;
		esac
	done < "${ENV_FILE}"
fi
# Preserve Wayland / Hyprland / Omarchy app_id matching Desktop Entry StartupWMClass
export GDK_BACKEND="${GDK_BACKEND:-wayland,x11}"
# Prevent blank grey WebKitGTK 2.42+ windows on Wayland / Apple Silicon GPUs
export WEBKIT_DISABLE_DMABUF_RENDERER="${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
export WEBKIT_DISABLE_COMPOSITING_MODE="${WEBKIT_DISABLE_COMPOSITING_MODE:-1}"
exec "${APP_BIN}" "$@"
LAUNCHER
chmod 755 "${STAGE}/bin/showrunner-studio"

# Desktop entry (XDG / Omarchy / Hyprland Walker / Rofi / GNOME / KDE)
cat <<DESKTOP > "${STAGE}/share/applications/${SLUG}.desktop"
[Desktop Entry]
Type=Application
Version=1.0
Name=Showrunner Media Studio
GenericName=Broadcast Media Workstation
Comment=Connect to your Showrunner, monitor video downloads, brand & compile shows
Exec=showrunner-studio %u
Icon=${SLUG}
Terminal=false
Categories=AudioVideo;Video;AudioVideoEditing;
Keywords=showrunner;video;broadcast;media;studio;
StartupWMClass=Showrunner-MediaStudio
MimeType=x-scheme-handler/showrunner;x-scheme-handler/aimvs;
DESKTOP

# Standalone user-local installer (works with zero repo / pnpm checkout)
cat <<'INSTALLER' > "${STAGE}/install.sh"
#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

SITE_URL=""
while [ "$#" -gt 0 ]; do
	case "$1" in
		--site-url)
			SITE_URL="${2:-}"
			shift 2
			;;
		--site-url=*)
			SITE_URL="${1#*=}"
			shift
			;;
		*)
			shift
			;;
	esac
done

BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_ROOT="${HOME}/.local/share/showrunner-mediastudio"
BIN_DIR="${HOME}/.local/bin"
APPS_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/1024x1024/apps"
ENV_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/showrunner-media-studio"

echo "=== Installing Showrunner Media Studio (Linux / Omarchy) ==="
mkdir -p "${INSTALL_ROOT}" "${BIN_DIR}" "${APPS_DIR}" "${ICON_DIR}" "${ENV_DIR}"

rm -rf "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/StudioRuntime"
cp -a "${BUNDLE_DIR}/bin" "${INSTALL_ROOT}/bin"
cp -a "${BUNDLE_DIR}/StudioRuntime" "${INSTALL_ROOT}/StudioRuntime"
for doc in LICENSE NOTICE README.md; do
	[ -f "${BUNDLE_DIR}/${doc}" ] && cp "${BUNDLE_DIR}/${doc}" "${INSTALL_ROOT}/${doc}"
done

if [ -n "${SITE_URL}" ]; then
	if [[ "${SITE_URL}" =~ ^https://[^[:space:]\'\"\$\\\`]+$ ]] || [[ "${SITE_URL}" =~ ^http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?(/[^[:space:]\'\"\$\\\`]*)?$ ]]; then
		SITE_URL="${SITE_URL%/}"
		printf "SHOWRUNNER_BASE_URL='%s'\n" "${SITE_URL}" > "${ENV_DIR}/env"
		chmod 600 "${ENV_DIR}/env"
		echo "Saved default Showrunner Cubi URL: ${SITE_URL}"
	else
		echo "Error: --site-url must be an https:// origin or loopback http:// origin." >&2
		exit 1
	fi
fi

ln -sf "${INSTALL_ROOT}/bin/showrunner-studio" "${BIN_DIR}/showrunner-studio"
if [ -f "${BUNDLE_DIR}/share/icons/hicolor/1024x1024/apps/showrunner-mediastudio.png" ]; then
	cp "${BUNDLE_DIR}/share/icons/hicolor/1024x1024/apps/showrunner-mediastudio.png" "${ICON_DIR}/showrunner-mediastudio.png"
fi

sed "s|^Exec=.*|Exec=${BIN_DIR}/showrunner-studio %u|" \
	"${BUNDLE_DIR}/share/applications/showrunner-mediastudio.desktop" \
	> "${APPS_DIR}/showrunner-mediastudio.desktop"

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "${APPS_DIR}" 2>/dev/null || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" 2>/dev/null || true
command -v xdg-mime >/dev/null 2>&1 && {
	xdg-mime default showrunner-mediastudio.desktop x-scheme-handler/showrunner 2>/dev/null || true
	xdg-mime default showrunner-mediastudio.desktop x-scheme-handler/aimvs 2>/dev/null || true
}

echo ""
echo "Preflight check:"
if command -v ffmpeg >/dev/null 2>&1; then
	FFMPEG_FILTERS="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
	if grep -q '\bdrawtext\b' <<<"${FFMPEG_FILTERS}"; then
		echo "  ✓ ffmpeg with drawtext found: $(command -v ffmpeg)"
	else
		echo "  ! ffmpeg found, but drawtext filter is missing (branding overlays need libfreetype)."
	fi
else
	echo "  ! ffmpeg not found. On Arch / Omarchy run: sudo pacman -S ffmpeg webkit2gtk-4.1"
fi

echo ""
echo "Installed to: ${INSTALL_ROOT}"
echo "Launcher:     ${BIN_DIR}/showrunner-studio"
echo "Desktop app:  Showrunner Media Studio (available in Walker / app launcher)"
INSTALLER
chmod 755 "${STAGE}/install.sh"

cat <<'UNINSTALLER' > "${STAGE}/uninstall.sh"
#!/usr/bin/env bash
set -euo pipefail

rm -f "${HOME}/.local/bin/showrunner-studio"
rm -f "${HOME}/.local/share/applications/showrunner-mediastudio.desktop"
rm -f "${HOME}/.local/share/icons/hicolor/1024x1024/apps/showrunner-mediastudio.png"
rm -rf "${HOME}/.local/share/showrunner-mediastudio/bin" "${HOME}/.local/share/showrunner-mediastudio/StudioRuntime"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "${HOME}/.local/share/applications" 2>/dev/null || true
echo "Uninstalled Showrunner Media Studio binaries (your data in ~/.local/share/showrunner-mediastudio/data was preserved)."
UNINSTALLER
chmod 755 "${STAGE}/uninstall.sh"

printf '\n== Step 5/5: Creating archive, Arch/Omarchy PKGBUILD, and receipt ==\n'
mkdir -p "${DIST_DIR}"
tar -czf "${TARBALL}" -C "${STAGE_PARENT}" "${BUNDLE_BASE}"

DIGEST="$(sha256sum "${TARBALL}" | awk '{print $1}')"
BYTES="$(stat -c%s "${TARBALL}")"

SIGNED=false
if [ -n "${MINISIGN_SECRET_KEY:-}" ]; then
	command -v minisign >/dev/null 2>&1 || refuse "ms_linux_minisign_absent" "MINISIGN_SECRET_KEY is set but minisign is not installed"
	minisign -Sm "${TARBALL}" -s "${MINISIGN_SECRET_KEY}"
	SIGNED=true
fi

# Arch Linux / Omarchy PKGBUILD (installs cleanly into /opt/showrunner-mediastudio)
PKGVER="${VERSION//-/.}"
cat <<PKGBUILD > "${PKGBUILD_OUT}"
# Maintainer: Nexartis <open-source@nexartis.com>
pkgname=showrunner-mediastudio-bin
pkgver=${PKGVER}
pkgrel=1
pkgdesc="AIMVS Showrunner Media Studio — multi-Showrunner video intake, download monitor, branding, and compilation workstation"
arch=('${ARCH}')
url="https://github.com/Nexartis/showrunner-media-studio"
license=('MIT')
depends=('ffmpeg' 'webkit2gtk-4.1' 'gtk3')
optdepends=('libva: VA-API hardware video encoding' 'nvidia-utils: NVIDIA NVENC hardware encoding')
source=("${BUNDLE_BASE}.tar.gz")
sha256sums=('${DIGEST}')

package() {
	cd "\${srcdir}/${BUNDLE_BASE}"
	install -dm755 "\${pkgdir}/opt/${SLUG}"
	cp -a bin StudioRuntime "\${pkgdir}/opt/${SLUG}/"
	for doc in LICENSE NOTICE README.md; do
		if [ -f "\${doc}" ]; then
			install -Dm644 "\${doc}" "\${pkgdir}/usr/share/licenses/\${pkgname}/\${doc}"
		fi
	done
	install -dm755 "\${pkgdir}/usr/bin"
	ln -s "/opt/${SLUG}/bin/showrunner-studio" "\${pkgdir}/usr/bin/showrunner-studio"
	install -Dm644 "share/applications/${SLUG}.desktop" "\${pkgdir}/usr/share/applications/${SLUG}.desktop"
	if [ -f "share/icons/hicolor/1024x1024/apps/${SLUG}.png" ]; then
		install -Dm644 "share/icons/hicolor/1024x1024/apps/${SLUG}.png" "\${pkgdir}/usr/share/icons/hicolor/1024x1024/apps/${SLUG}.png"
	fi
}
PKGBUILD

RELEASE_ARCH="x64"
[ "${ARCH}" = "aarch64" ] && RELEASE_ARCH="arm64"
RELEASE_LINUX_DIR="${REPO_DIR}/dist/linux"
mkdir -p "${RELEASE_LINUX_DIR}"
cp "${TARBALL}" "${RELEASE_LINUX_DIR}/showrunner-media-studio-${VERSION}-linux-${RELEASE_ARCH}.tar.gz"
cp "${TARBALL}" "${RELEASE_LINUX_DIR}/showrunner-media-studio-linux-${RELEASE_ARCH}.tar.gz"
printf '%s  showrunner-media-studio-%s-linux-%s.tar.gz\n' "${DIGEST}" "${VERSION}" "${RELEASE_ARCH}" > "${RELEASE_LINUX_DIR}/showrunner-media-studio-${VERSION}-linux-${RELEASE_ARCH}.tar.gz.sha256"
printf '%s  showrunner-media-studio-linux-%s.tar.gz\n' "${DIGEST}" "${RELEASE_ARCH}" > "${RELEASE_LINUX_DIR}/showrunner-media-studio-linux-${RELEASE_ARCH}.tar.gz.sha256"
cp "${PKGBUILD_OUT}" "${RELEASE_LINUX_DIR}/PKGBUILD"

node - "${RECEIPT}" "${VERSION}" "${ARCH}" "${DIGEST}" "${BYTES}" "${TARBALL}" "${SIGNED}" <<'JSON'
const [, , out, version, arch, sha, bytes, artifact, signedStr] = process.argv;
const fs = require('node:fs');
const path = require('node:path');
fs.writeFileSync(out, JSON.stringify({
  schema: 'showrunner-media-studio-linux-distribution/v1',
  platform: 'linux',
  targets: ['linux', 'arch', 'omarchy'],
  arch,
  artifact: path.basename(artifact),
  version,
  tarball_sha256: sha,
  tarball_bytes: Number(bytes),
  self_contained_runtime: true,
  signed: signedStr === 'true',
  recordedAt: new Date().toISOString()
}, null, 2) + '\n');
JSON

printf '\nbuild-linux: ok — %s (%s bytes, sha256=%s)\n' "${TARBALL}" "${BYTES}" "${DIGEST}"
printf 'build-linux: Arch/Omarchy PKGBUILD written to %s\n' "${PKGBUILD_OUT}"
printf 'build-linux: receipt written to %s\n' "${RECEIPT}"
