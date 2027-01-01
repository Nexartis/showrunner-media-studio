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
#   - Self-contained `StudioRuntime/` (adapter-node server + portable `node` binary
#     + Linux native addons `better-sqlite3`, `sharp`, `onnxruntime-node` +
#     `build/client/fonts` + bundled esbuild show-compiler workers)
#   - XDG `.desktop` entry (`StartupWMClass=com.deno.desktop.showrunner-mediastudio`,
#     `x-scheme-handler/showrunner;x-scheme-handler/aimvs;`)
#   - Multi-size `hicolor` application icons (48x48, 128x128, 256x256, 512x512, 1024x1024)
#   - Standalone `install.sh` / `uninstall.sh` (zero repo or pnpm dependency)
#   - Arch Linux / Omarchy `PKGBUILD` recipe for `makepkg -si` (`options=('!strip' '!debug')`)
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

# Deno 2.9.10 QuickJS placed the final read-only mapping over a writable
# page on 16 KiB hosts. Keep this in sync with the Linux ARM64 release job.
DENO_REQUIREMENT="2.x"
BUILD_TASK="build:linux"
if [ "${ARCH}" = "aarch64" ]; then
	BUILD_TASK="build:linux:arm64"
	DENO_REQUIREMENT="2.9.9"
	printf 'Linux ARM64 packaging requires Deno %s (QuickJS)\n' "${DENO_REQUIREMENT}"
fi

BUNDLE_BASE="${APP_NAME}-${VERSION}-linux-${ARCH}"
TARBALL="${DIST_DIR}/${BUNDLE_BASE}.tar.gz"
PKGBUILD_OUT="${DIST_DIR}/PKGBUILD"
RECEIPT="${DIST_DIR}/${BUNDLE_BASE}.receipt.json"
STAGE_BASE="${NEXARTIS_BUILD_TMP:-${DIST_DIR}/.stage}"

deno_status="absent"; command -v deno >/dev/null 2>&1 && deno_status="present"
node_status="absent"; command -v node >/dev/null 2>&1 && node_status="present"
tar_status="absent"; command -v tar >/dev/null 2>&1 && tar_status="present"
ffmpeg_status="absent"; command -v ffmpeg >/dev/null 2>&1 && ffmpeg_status="present"
minisign_status="absent"; command -v minisign >/dev/null 2>&1 && minisign_status="present"

cat <<PLAN
build-linux plan (${APP_NAME} ${VERSION} · Linux / Omarchy ${ARCH})
  host             ${HOST_OS} (${HOST_ARCH})
  deno             [${deno_status}] (task: ${BUILD_TASK})
  node             [${node_status}]
  tar              [${tar_status}]
  ffmpeg           [${ffmpeg_status}]
  minisign         [${minisign_status}] (MINISIGN_SECRET_KEY=$([ -n "${MINISIGN_SECRET_KEY:-}" ] && printf 'set' || printf 'UNSET'))
  stage base       ${STAGE_BASE}
  tarball          ${TARBALL}
  arch pkgbuild    ${PKGBUILD_OUT}
  receipt          ${RECEIPT}

  1. node scripts/build-icons.mjs                  (application icons + multi-size hicolor set)
  2. node scripts/desktop-runtime.mjs --verify     (self-contained StudioRuntime + native addons + workers)
  3. deno task --config desktop/deno.json ${BUILD_TASK}
  4. stage self-contained bundle (bin/, StudioRuntime/, portable node, .desktop, multi-size hicolor icons, install.sh with swap recovery, uninstall.sh)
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

command -v deno >/dev/null 2>&1 || refuse "ms_linux_deno_absent" "deno is not on PATH" "select Deno ${DENO_REQUIREMENT} on PATH"
command -v node >/dev/null 2>&1 || refuse "ms_linux_node_absent" "node is not on PATH" "install Node.js 22+ (pacman -S nodejs)"
command -v tar >/dev/null 2>&1 || refuse "ms_linux_tar_absent" "tar is not on PATH"

if [ "${ARCH}" = "aarch64" ]; then
	# Check in the same directory as the task in case a version manager is in use.
	deno_info="$(cd "${DESKTOP_DIR}" && deno --version)" || refuse "ms_linux_deno_version" "cannot read the ARM64 Deno version"
	read -r tool version _ <<<"${deno_info}"
	if [[ "${tool}" != deno || "${version}" != "${DENO_REQUIREMENT}" ]]; then
		refuse "ms_linux_deno_version" "Linux ARM64 packaging requires Deno ${DENO_REQUIREMENT}" \
			"select the release toolchain and rerun the build"
	fi
fi

printf '\n== Step 1/5: Generating application icons ==\n'
(cd "${REPO_DIR}" && node scripts/build-icons.mjs)

printf '\n== Step 2/5: Building and verifying bundled StudioRuntime ==\n'
(cd "${REPO_DIR}" && node scripts/desktop-runtime.mjs --verify)

RUNTIME_SRC="${SCRIPT_DIR}/runtime"
[ -f "${RUNTIME_SRC}/build/index.js" ] || \
	refuse "ms_linux_runtime_absent" "scripts/desktop-runtime.mjs produced no build/index.js in ${RUNTIME_SRC}"

printf '\n== Step 3/5: Compiling native Deno Desktop Linux binary ==\n'
rm -rf "${DESKTOP_DIR:?}/${APP_NAME}"
if [ "${ARCH}" = "aarch64" ]; then
	# QuickJS avoids V8 page assumptions. Check the generated ELF layout separately.
	echo "[build-linux] Compiling ARM64 Linux Deno Desktop with --engine quickjs"
	(cd "${DESKTOP_DIR}" && deno task build:linux:arm64)
else
	(cd "${DESKTOP_DIR}" && deno task build:linux)
fi
[ -e "${DESKTOP_DIR}/${APP_NAME}" ] || \
	refuse "ms_linux_binary_absent" "expected compiled binary/bundle not found: ${DESKTOP_DIR}/${APP_NAME}"

printf '\n== Step 4/5: Staging self-contained Linux / Omarchy bundle ==\n'
mkdir -p "${STAGE_BASE}"
STAGE_PARENT="$(mktemp -d "${STAGE_BASE}/build-linux.XXXXXX")"
trap 'rm -rf "${STAGE_PARENT}"' EXIT
STAGE="${STAGE_PARENT}/${BUNDLE_BASE}"
mkdir -p \
	"${STAGE}/bin" \
	"${STAGE}/share/applications" \
	"${STAGE}/share/icons/hicolor"

if [ -d "${DESKTOP_DIR}/${APP_NAME}" ]; then
	cp -a "${DESKTOP_DIR}/${APP_NAME}/." "${STAGE}/bin/"
else
	cp "${DESKTOP_DIR}/${APP_NAME}" "${STAGE}/bin/${APP_NAME}"
fi
# Remove any stray Deno-generated desktop entry from bin/ so only our canonical
# XDG entry is shipped.
rm -f "${STAGE}/bin"/com.deno.desktop.*.desktop
chmod 755 "${STAGE}/bin/${APP_NAME}"

cp -a "${RUNTIME_SRC}" "${STAGE}/StudioRuntime"
node "${REPO_DIR}/scripts/stage-portable-node.mjs" "${STAGE}/StudioRuntime/node"
if [ "${ARCH}" = "aarch64" ]; then
	node "${REPO_DIR}/scripts/verify-linux-arm64.mjs" --portable "${STAGE}/bin" "${STAGE}/StudioRuntime" || \
		refuse "ms_linux_arm64_layout" "ARM64 bundle failed load layout verification" \
			"rebuild with a compatible Deno toolchain and test native launch on 4 and 16 KiB systems"
fi

for doc in LICENSE NOTICE README.md; do
	if [ -f "${REPO_DIR}/${doc}" ]; then
		cp "${REPO_DIR}/${doc}" "${STAGE}/${doc}"
	fi
done

node "${REPO_DIR}/scripts/build-icons.mjs" \
	--linux-hicolor "${STAGE}/share/icons/hicolor" \
	--slug "${SLUG}"

cp "${SCRIPT_DIR}/check-gstreamer.sh" "${STAGE}/bin/check-gstreamer.sh"

# Launcher wrapper supporting Wayland / Hyprland / Omarchy and protocol URLs
cat <<'LAUNCHER' > "${STAGE}/bin/showrunner-studio"
#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

SELF_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
BIN_DIR="$(cd "$(dirname "${SELF_PATH}")" && pwd)"
ROOT_DIR="$(cd "${BIN_DIR}/.." && pwd)"
APP_BIN="${BIN_DIR}/Showrunner-MediaStudio"
RUNTIME_DIR="${ROOT_DIR}/StudioRuntime"
RUNTIME_NODE="${RUNTIME_DIR}/node"
RUNTIME_ENTRY="${RUNTIME_DIR}/build/index.js"
XDG_DATA="${XDG_DATA_HOME:-${HOME}/.local/share}"
ENV_FILE="${XDG_CONFIG_HOME:-${HOME}/.config}/showrunner-media-studio/env"

if [ -f "${ENV_FILE}" ] && [ ! -L "${ENV_FILE}" ] && [ -O "${ENV_FILE}" ]; then
	while IFS= read -r line || [ -n "${line}" ]; do
		line="${line#"${line%%[![:space:]]*}"}"
		[ -z "${line}" ] && continue
		[[ "${line}" == \#* ]] && continue
		if [[ "${line}" =~ ^export[[:space:]]+(.+)$ ]]; then
			line="${BASH_REMATCH[1]}"
		fi
		[[ "${line}" == *=* ]] || continue
		key="${line%%=*}"
		val="${line#*=}"
		key="${key#"${key%%[![:space:]]*}"}"
		key="${key%"${key##*[![:space:]]}"}"
		val="${val#"${val%%[![:space:]]*}"}"
		val="${val%"${val##*[![:space:]]}"}"
		if [ "${#val}" -ge 2 ] && [[ "${val}" == \'*\' ]]; then
			val="${val:1:${#val}-2}"
		elif [ "${#val}" -ge 2 ] && [[ "${val}" == \"*\" ]]; then
			val="${val:1:${#val}-2}"
		fi
		[ -n "${val}" ] || continue
		case "${key}" in
			NODE_COMPILE_CACHE)
				norm_cache="$(realpath -m -- "${val}" 2>/dev/null || printf '%s' "${val}" | sed -E 's#/+#/#g')"
				if [ "${norm_cache}" != "/tmp" ] && [[ "${norm_cache}" != /tmp/* ]] && [ -z "${!key:-}" ]; then
					export "${key}=${val}"
				fi
				;;
			SHOWRUNNER_BASE_URL|SHOWRUNNER_ALLOWED_ORIGINS|MEDIA_STUDIO_DATA_DIR|MEDIA_STUDIO_INTAKE_ROOT|MEDIA_STUDIO_ARTIFACT_ROOT|MEDIA_STUDIO_VAAPI_DEVICE|MEDIA_STUDIO_FFMPEG_THREADS|MEDIA_STUDIO_ONNX_THREADS|MEDIA_STUDIO_SHARP_CONCURRENCY|MEDIA_STUDIO_DISABLE_AUTOPILOT|DJ_SETS_VIDEO_ENCODER|LIBVA_DRIVER_NAME|LIBVA_DRIVERS_PATH|WEBKIT_DISABLE_DMABUF_RENDERER|WEBKIT_DISABLE_COMPOSITING_MODE|WEBKIT_DMABUF_RENDERER_FORCE_SHM|GDK_BACKEND)
				if [ -z "${!key:-}" ]; then
					export "${key}=${val}"
				fi
				;;
		esac
	done < "${ENV_FILE}"
fi

DATA_DIR="${MEDIA_STUDIO_DATA_DIR:-${XDG_DATA}/showrunner-mediastudio/data}"
LOCK_FILE="${DATA_DIR}/media-studio-desktop.lock.json"

is_owned_pid() {
	local pid="$1"
	[[ "${pid}" =~ ^[0-9]+$ ]] || return 1
	[ "${pid}" -gt 1 ] || return 1
	[ "${pid}" -ne "$$" ] || return 1
	[ -d "/proc/${pid}" ] || return 1
	[ -O "/proc/${pid}" ] || return 1
	local exe exe_base cmdline argv0
	exe="$(readlink "/proc/${pid}/exe" 2>/dev/null || true)"
	exe="${exe% (deleted)}"
	if [ "${exe}" = "${APP_BIN}" ] || [ "${exe}" = "${RUNTIME_NODE}" ]; then
		return 0
	fi
	cmdline="$(tr '\0' '\n' < "/proc/${pid}/cmdline" 2>/dev/null || true)"
	argv0="$(head -n1 <<<"${cmdline}")"
	if [ "${argv0}" = "${APP_BIN}" ]; then
		return 0
	fi
	exe_base="${exe##*/}"
	if [[ "${exe_base}" == "node" || "${exe_base}" =~ ^node[0-9]+$ ]]; then
		if grep -Fxq "${RUNTIME_ENTRY}" <<<"${cmdline}"; then
			return 0
		fi
	fi
	return 1
}

stop_owned_processes() {
	local -a pids=()
	local seen=" "
	if [ -f "${LOCK_FILE}" ]; then
		local lock_pid
		lock_pid="$(sed -nE 's/.*"pid"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' "${LOCK_FILE}" | head -n1 || true)"
		if [ -n "${lock_pid}" ] && is_owned_pid "${lock_pid}"; then
			pids+=("${lock_pid}")
			seen="${seen}${lock_pid} "
		fi
	fi
	local proc_dir p
	for proc_dir in /proc/[0-9]*; do
		p="${proc_dir#/proc/}"
		case "${seen}" in
			*" ${p} "*) continue ;;
		esac
		if is_owned_pid "${p}"; then
			pids+=("${p}")
			seen="${seen}${p} "
		fi
	done

	if [ "${#pids[@]}" -gt 0 ]; then
		for p in "${pids[@]}"; do
			kill -TERM "${p}" 2>/dev/null || true
		done
		local i=0
		while [ "${i}" -lt 25 ]; do
			local still_alive=0
			for p in "${pids[@]}"; do
				if is_owned_pid "${p}"; then
					still_alive=1
					break
				fi
			done
			[ "${still_alive}" = "0" ] && break
			sleep 0.1
			i=$((i + 1))
		done
		for p in "${pids[@]}"; do
			if is_owned_pid "${p}"; then
				kill -KILL "${p}" 2>/dev/null || true
			fi
		done
	fi

	if [ -f "${LOCK_FILE}" ]; then
		local lp
		lp="$(sed -nE 's/.*"pid"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' "${LOCK_FILE}" | head -n1 || true)"
		if [ -z "${lp}" ] || ! kill -0 "${lp}" 2>/dev/null; then
			rm -f "${LOCK_FILE}"
		fi
	fi
}

if [ "${1:-}" = "--status" ]; then
	VERSION="unknown"
	if [ -f "${RUNTIME_DIR}/package.json" ]; then
		VERSION="$(sed -nE 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "${RUNTIME_DIR}/package.json" | head -n1 || printf 'unknown')"
	fi
	DESKTOP_PORT="5180"
	RUNTIME_PORT="5191"
	LOCK_STATE="absent"
	if [ -f "${LOCK_FILE}" ]; then
		LOCK_PID="$(sed -nE 's/.*"pid"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' "${LOCK_FILE}" | head -n1 || true)"
		LOCK_DPORT="$(sed -nE 's/.*"port"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' "${LOCK_FILE}" | head -n1 || true)"
		LOCK_RPORT="$(sed -nE 's/.*"runtimePort"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' "${LOCK_FILE}" | head -n1 || true)"
		[ -n "${LOCK_DPORT}" ] && DESKTOP_PORT="${LOCK_DPORT}"
		[ -n "${LOCK_RPORT}" ] && RUNTIME_PORT="${LOCK_RPORT}"
		if [ -n "${LOCK_PID}" ] && kill -0 "${LOCK_PID}" 2>/dev/null; then
			LOCK_STATE="pid ${LOCK_PID} (running)"
		else
			LOCK_STATE="pid ${LOCK_PID:-unknown} (stale)"
		fi
	fi
	DESKTOP_HEALTH="offline"
	RUNTIME_HEALTH="offline"
	if command -v curl >/dev/null 2>&1; then
		if curl -fsS --max-time 2 "http://127.0.0.1:${DESKTOP_PORT}/health" >/dev/null 2>&1; then
			DESKTOP_HEALTH="online (http://127.0.0.1:${DESKTOP_PORT}/health)"
		fi
		if curl -fsS --max-time 2 "http://127.0.0.1:${RUNTIME_PORT}/api/health" >/dev/null 2>&1; then
			RUNTIME_HEALTH="online (http://127.0.0.1:${RUNTIME_PORT}/api/health)"
		fi
	else
		DESKTOP_HEALTH="unprobed (curl not installed)"
		RUNTIME_HEALTH="unprobed (curl not installed)"
	fi
	echo "=== Showrunner Media Studio (Linux / Omarchy) ==="
	echo "Version:      ${VERSION}"
	echo "Install Root: ${ROOT_DIR}"
	echo "Binary:       ${APP_BIN}"
	echo "Runtime:      ${RUNTIME_DIR}"
	echo "Data Dir:     ${DATA_DIR}"
	echo "Lockfile:     ${LOCK_STATE}"
	echo "Desktop HTTP: ${DESKTOP_HEALTH}"
	echo "Runtime API:  ${RUNTIME_HEALTH}"
	echo "Session:      desktop=${XDG_CURRENT_DESKTOP:-unknown} wayland=${WAYLAND_DISPLAY:-unset} hyprland=$([ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ] && printf 'active' || printf 'inactive') gdk=${GDK_BACKEND:-wayland,x11}"
	if command -v ffmpeg >/dev/null 2>&1; then
		FFMPEG_FILTERS="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
		FFMPEG_ENCODERS="$(ffmpeg -hide_banner -encoders 2>/dev/null || true)"
		DRAWTEXT_STATE="WARNING: drawtext missing"
		if grep -q '\bdrawtext\b' <<<"${FFMPEG_FILTERS}"; then
			DRAWTEXT_STATE="drawtext OK"
		fi
		VAAPI_DEV="${MEDIA_STUDIO_VAAPI_DEVICE:-/dev/dri/renderD128}"
		VAAPI_STATE="vaapi unavailable"
		if grep -q '\bh264_vaapi\b' <<<"${FFMPEG_ENCODERS}" && [ -r "${VAAPI_DEV}" ] && [ -w "${VAAPI_DEV}" ]; then
			VAAPI_STATE="vaapi OK (${VAAPI_DEV})"
		elif grep -q '\bh264_vaapi\b' <<<"${FFMPEG_ENCODERS}" && [ -e "${VAAPI_DEV}" ]; then
			VAAPI_STATE="vaapi encoder present (device ${VAAPI_DEV} lacks R/W permission)"
		elif grep -q '\bh264_vaapi\b' <<<"${FFMPEG_ENCODERS}"; then
			VAAPI_STATE="vaapi encoder present (device ${VAAPI_DEV} absent)"
		fi
		echo "FFmpeg:       $(command -v ffmpeg) (${DRAWTEXT_STATE}; ${VAAPI_STATE})"
	else
		echo "FFmpeg:       NOT FOUND (install ffmpeg)"
	fi
	bash "${BIN_DIR}/check-gstreamer.sh" --status || true
	exit 0
elif [ "${1:-}" = "--stop" ]; then
	stop_owned_processes
	exit 0
fi

bash "${BIN_DIR}/check-gstreamer.sh"
SOFTWARE_GL=0
FORWARD_ARGS=()
for arg in "$@"; do
	if [ "${arg}" = "--software-gl" ]; then
		SOFTWARE_GL=1
	else
		FORWARD_ARGS+=("${arg}")
	fi
done

export MEDIA_STUDIO_RUNTIME_ROOT="${RUNTIME_DIR}"

# Preserve Wayland / Hyprland / Omarchy app_id matching Desktop Entry StartupWMClass
export GDK_BACKEND="${GDK_BACKEND:-wayland,x11}"
# Prevent blank WebKitGTK 2.42+ DMABUF presentation bugs on Wayland / Apple Silicon GPUs
export WEBKIT_DISABLE_DMABUF_RENDERER="${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
if [ "${SOFTWARE_GL}" = "1" ]; then
	export WEBKIT_DISABLE_COMPOSITING_MODE=1
fi
exec "${APP_BIN}" "${FORWARD_ARGS[@]}"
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
StartupWMClass=com.deno.desktop.showrunner-mediastudio
SingleMainWindow=true
StartupNotify=true
MimeType=x-scheme-handler/showrunner;x-scheme-handler/aimvs;
DESKTOP

# Standalone user-local installer (works with zero repo / pnpm checkout)
cat <<'INSTALLER' > "${STAGE}/install.sh"
#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail
# Use predictable globs for backup checks, running processes and optional desktop files.
set +f
unset GLOBIGNORE
shopt -u failglob

SITE_URL=""
while [ "$#" -gt 0 ]; do
	case "$1" in
		--site-url|--site)
			if [ "$#" -lt 2 ]; then
				echo "Missing value for $1" >&2
				exit 2
			fi
			SITE_URL="$2"
			shift 2
			;;
		--site-url=*|--site=*)
			SITE_URL="${1#*=}"
			shift
			;;
		*)
			shift
			;;
	esac
done

BUNDLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
XDG_DATA="${XDG_DATA_HOME:-${HOME}/.local/share}"
INSTALL_ROOT="${XDG_DATA}/showrunner-mediastudio"

# Bash globs and file tests can silently miss inaccessible backups.
cannot_check_upgrade() {
	echo 'Cannot inspect Studio upgrade backups. Check permissions on the install directory and .stage.*/previous before retrying.' >&2
	exit 1
}
if [[ -d "$INSTALL_ROOT" && ( ! -r "$INSTALL_ROOT" || ! -x "$INSTALL_ROOT" ) ]]; then
	cannot_check_upgrade
fi

# Source and archive upgrades use six and eight random characters respectively.
# Ignore empty stages after manual recovery and never follow links into a stage.
for stage in "${INSTALL_ROOT}"/.stage.*; do
	[[ ${stage##*/} =~ ^\.stage\.([A-Za-z0-9]{6}|[A-Za-z0-9]{8})$ ]] || continue
	[[ ! -L "$stage" && -d "$stage" ]] || continue
	[[ -x "$stage" ]] || cannot_check_upgrade
	saved="$stage/previous"
	[[ ! -L "$saved" && -d "$saved" ]] || continue
	[[ -x "$saved" ]] || cannot_check_upgrade
	for name in bin StudioRuntime; do
		if [[ -L "$saved/$name" || -e "$saved/$name" ]]; then
			echo 'Possible interrupted Studio upgrade. Keep all staged files. Verify bin, StudioRuntime, desktop entries and site settings. Restore or archive the backups in .stage.*/previous before retrying.' >&2
			exit 1
		fi
	done
done
bash "${BUNDLE_DIR}/bin/check-gstreamer.sh"
BIN_DIR="${HOME}/.local/bin"
APPS_DIR="${XDG_DATA}/applications"
HICOLOR_DIR="${XDG_DATA}/icons/hicolor"
ENV_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/showrunner-media-studio"
ENV_FILE="${ENV_DIR}/env"
DATA_DIR="${MEDIA_STUDIO_DATA_DIR:-${INSTALL_ROOT}/data}"
LOCK_FILE="${DATA_DIR}/media-studio-desktop.lock.json"

is_owned_pid() {
	local pid="$1"
	local app_bin="${INSTALL_ROOT}/bin/Showrunner-MediaStudio"
	local runtime_node="${INSTALL_ROOT}/StudioRuntime/node"
	local runtime_entry="${INSTALL_ROOT}/StudioRuntime/build/index.js"
	[[ "${pid}" =~ ^[0-9]+$ ]] || return 1
	[ "${pid}" -gt 1 ] || return 1
	[ "${pid}" -ne "$$" ] || return 1
	[ -d "/proc/${pid}" ] || return 1
	[ -O "/proc/${pid}" ] || return 1
	local exe exe_base cmdline argv0
	exe="$(readlink "/proc/${pid}/exe" 2>/dev/null || true)"
	exe="${exe% (deleted)}"
	if [ "${exe}" = "${app_bin}" ] || [ "${exe}" = "${runtime_node}" ]; then
		return 0
	fi
	cmdline="$(tr '\0' '\n' < "/proc/${pid}/cmdline" 2>/dev/null || true)"
	argv0="$(head -n1 <<<"${cmdline}")"
	if [ "${argv0}" = "${app_bin}" ]; then
		return 0
	fi
	exe_base="${exe##*/}"
	if [[ "${exe_base}" == "node" || "${exe_base}" =~ ^node[0-9]+$ ]]; then
		if grep -Fxq "${runtime_entry}" <<<"${cmdline}"; then
			return 0
		fi
	fi
	return 1
}

stop_existing_install() {
	if [ -x "${INSTALL_ROOT}/bin/showrunner-studio" ]; then
		"${INSTALL_ROOT}/bin/showrunner-studio" --stop 2>/dev/null || true
	fi
	local -a pids=()
	local seen=" "
	if [ -f "${LOCK_FILE}" ]; then
		local lp
		lp="$(sed -nE 's/.*"pid"[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' "${LOCK_FILE}" | head -n1 || true)"
		if [ -n "${lp}" ] && is_owned_pid "${lp}"; then
			pids+=("${lp}")
			seen="${seen}${lp} "
		fi
	fi
	local proc_dir p
	for proc_dir in /proc/[0-9]*; do
		p="${proc_dir#/proc/}"
		case "${seen}" in
			*" ${p} "*) continue ;;
		esac
		if is_owned_pid "${p}"; then
			pids+=("${p}")
			seen="${seen}${p} "
		fi
	done
	if [ "${#pids[@]}" -gt 0 ]; then
		for p in "${pids[@]}"; do
			if is_owned_pid "${p}"; then
				kill -TERM "${p}" 2>/dev/null || true
			fi
		done
		local i=0
		while [ "${i}" -lt 25 ]; do
			local alive=0
			for p in "${pids[@]}"; do
				if is_owned_pid "${p}"; then
					alive=1
					break
				fi
			done
			[ "${alive}" = "0" ] && break
			sleep 0.1
			i=$((i + 1))
		done
		for p in "${pids[@]}"; do
			if is_owned_pid "${p}"; then
				kill -KILL "${p}" 2>/dev/null || true
			fi
		done
	fi
}

echo "=== Installing Showrunner Media Studio (Linux / Omarchy) ==="
mkdir -p "${INSTALL_ROOT}" "${BIN_DIR}" "${APPS_DIR}" "${HICOLOR_DIR}" "${ENV_DIR}"
chmod 700 "${ENV_DIR}"

if [ -n "${SITE_URL}" ]; then
	if [[ "${SITE_URL}" =~ ^https://[^[:space:]\'\"\$\\\`]+$ ]] || [[ "${SITE_URL}" =~ ^http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?(/[^[:space:]\'\"\$\\\`]*)?$ ]]; then
		SITE_URL="${SITE_URL%/}"
	else
		echo "Error: --site-url must be an https:// origin or loopback http:// origin." >&2
		exit 1
	fi
fi

check_settings() {
	[ -n "${SITE_URL}" ] || return 0
	if [ -L "${ENV_FILE}" ] || { [ -e "${ENV_FILE}" ] && { [ ! -f "${ENV_FILE}" ] || [ ! -O "${ENV_FILE}" ]; }; }; then
		echo "Refusing to replace settings without an owned regular file at ${ENV_FILE}" >&2
		exit 1
	fi
}
check_settings

STAGE_DIR="$(mktemp -d "${INSTALL_ROOT}/.stage.XXXXXXXX")"
PREV_DIR="${STAGE_DIR}/previous"
PUBLISHED=()

ENTRY_DIRS=()
TARGETS=()
INSTALLED=0
TMP_ENV=""

# Private sibling stages keep replacement atomic on each filesystem. Link
# existing entries without following symlinks or moving live files.
prepare_entry() {
	local target="$1"
	if [ -e "${target}" ] && [ ! -f "${target}" ] && [ ! -L "${target}" ]; then
		echo "Cannot replace ${target}" >&2
		exit 1
	fi
	ENTRY_DIR="$(mktemp -d "${target}.stage.XXXXXXXX")"
	ENTRY_DIRS+=("${ENTRY_DIR}")
	TARGETS+=("${target}")
	if [ -L "${target}" ] || [ -e "${target}" ]; then
		ln -PT "${target}" "${ENTRY_DIR}/previous"
	fi
}

finish_entries() {
	local i dir target
	for (( i=${#TARGETS[@]}-1; i>=0; i-- )); do
		dir="${ENTRY_DIRS[i]}"
		target="${TARGETS[i]}"
		if [ "$1" = rollback ] && (( i < INSTALLED )); then
			if [ -e "${dir}/previous" ] || [ -L "${dir}/previous" ]; then
				if ! mv -T "${dir}/previous" "${target}"; then
					echo "Cannot restore ${target}. Keeping ${dir}" >&2
					continue
				fi
			else
				rm -f "${target}" || continue
			fi
		fi
		rm -rf "${dir}" || echo "Cannot clean ${dir}" >&2
	done
}

rollback_install() {
	local component saved
	if [ -n "${TMP_ENV}" ]; then
		rm -f "${TMP_ENV}" || echo "Cannot clean ${TMP_ENV}" >&2
	fi
	finish_entries rollback
	for component in "${PUBLISHED[@]}"; do
		rm -rf "${INSTALL_ROOT:?}/${component:?}" || return 1
	done
	for component in bin StudioRuntime; do
		saved="${PREV_DIR}/${component}"
		if [ -e "${saved}" ] || [ -L "${saved}" ]; then
			# Keep the stage for manual recovery if restoration fails.
			mv -T "${saved}" "${INSTALL_ROOT}/${component}" || return 1
		fi
	done
	rm -rf "${STAGE_DIR}"
}
trap rollback_install EXIT

mkdir "${PREV_DIR}"
cp -a "${BUNDLE_DIR}/bin" "${STAGE_DIR}/bin"
rm -f "${STAGE_DIR}/bin"/com.deno.desktop.*.desktop
cp -a "${BUNDLE_DIR}/StudioRuntime" "${STAGE_DIR}/StudioRuntime"

for doc in LICENSE NOTICE README.md; do
	if [ -f "${BUNDLE_DIR}/${doc}" ]; then
		prepare_entry "${INSTALL_ROOT}/${doc}"
		cp "${BUNDLE_DIR}/${doc}" "${ENTRY_DIR}/new"
	fi
done

prepare_entry "${BIN_DIR}/showrunner-studio"
ln -sT "${INSTALL_ROOT}/bin/showrunner-studio" "${ENTRY_DIR}/new"
for size in 48x48 128x128 256x256 512x512 1024x1024; do
	src_icon="${BUNDLE_DIR}/share/icons/hicolor/${size}/apps/showrunner-mediastudio.png"
	if [ -f "${src_icon}" ]; then
		mkdir -p "${HICOLOR_DIR}/${size}/apps"
		prepare_entry "${HICOLOR_DIR}/${size}/apps/showrunner-mediastudio.png"
		cp "${src_icon}" "${ENTRY_DIR}/new"
	fi
done

prepare_entry "${APPS_DIR}/showrunner-mediastudio.desktop"
EXEC_LINE="Exec=\"${BIN_DIR}/showrunner-studio\" %u" \
	awk 'BEGIN { e = ENVIRON["EXEC_LINE"] } /^Exec=/ { print e; next } { print }' \
	"${BUNDLE_DIR}/share/applications/showrunner-mediastudio.desktop" \
	> "${ENTRY_DIR}/new"

stop_existing_install

# Back up both components before replacing either. Never touch data/.
for component in bin StudioRuntime; do
	live="${INSTALL_ROOT}/${component}"
	if [ -e "${live}" ] || [ -L "${live}" ]; then
		mv -T "${live}" "${PREV_DIR}/${component}"
	fi
done
for component in bin StudioRuntime; do
	mv -T "${STAGE_DIR}/${component}" "${INSTALL_ROOT}/${component}"
	PUBLISHED+=("${component}")
done
for i in "${!TARGETS[@]}"; do
	mv -T "${ENTRY_DIRS[i]}/new" "${TARGETS[i]}"
	INSTALLED=$((i + 1))
done

if [ -n "${SITE_URL}" ]; then
	check_settings
	TMP_ENV="$(mktemp "${ENV_FILE}.XXXXXXXX")"
	if [ -f "${ENV_FILE}" ] && [ ! -L "${ENV_FILE}" ] && [ -O "${ENV_FILE}" ]; then
		# grep returns 1 when the old site was the only setting.
		grep -vE '^[[:space:]]*(export[[:space:]]+)?SHOWRUNNER_BASE_URL[[:space:]]*=' "${ENV_FILE}" > "${TMP_ENV}" || [ "$?" -eq 1 ]
	fi
	printf "SHOWRUNNER_BASE_URL='%s'\n" "${SITE_URL}" >> "${TMP_ENV}"
	chmod 600 "${TMP_ENV}"
	check_settings
	mv -T "${TMP_ENV}" "${ENV_FILE}"
fi
trap - EXIT
finish_entries commit
rm -rf "${STAGE_DIR}" || echo "Cannot clean ${STAGE_DIR}" >&2
if [ -n "${SITE_URL}" ]; then
	echo "Saved default Showrunner Cubi URL"
fi

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "${APPS_DIR}" 2>/dev/null || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "${HICOLOR_DIR}" 2>/dev/null || true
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
# SPDX-License-Identifier: MIT
set -euo pipefail

PURGE=0
for arg in "$@"; do
	case "${arg}" in
		--purge|-purge) PURGE=1 ;;
	esac
done

XDG_DATA="${XDG_DATA_HOME:-${HOME}/.local/share}"
INSTALL_ROOT="${XDG_DATA}/showrunner-mediastudio"
APPS_DIR="${XDG_DATA}/applications"
HICOLOR_DIR="${XDG_DATA}/icons/hicolor"
CONFIG_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/showrunner-media-studio"

if [ -x "${INSTALL_ROOT}/bin/showrunner-studio" ]; then
	"${INSTALL_ROOT}/bin/showrunner-studio" --stop 2>/dev/null || true
fi

rm -f "${HOME}/.local/bin/showrunner-studio"
rm -f "${APPS_DIR}/showrunner-mediastudio.desktop"
for size in 48x48 128x128 256x256 512x512 1024x1024; do
	rm -f "${HICOLOR_DIR}/${size}/apps/showrunner-mediastudio.png"
done
rm -rf "${INSTALL_ROOT}/bin" "${INSTALL_ROOT}/StudioRuntime"

if [ "${PURGE}" = "1" ]; then
	rm -rf "${INSTALL_ROOT}" "${CONFIG_DIR}"
fi

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "${APPS_DIR}" 2>/dev/null || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "${HICOLOR_DIR}" 2>/dev/null || true
if [ "${PURGE}" = "1" ]; then
	echo "Purged Showrunner Media Studio installation, data, and config (${CONFIG_DIR})."
else
	echo "Uninstalled Showrunner Media Studio binaries (your data in ${INSTALL_ROOT}/data was preserved)."
fi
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
provides=('showrunner-mediastudio')
conflicts=('showrunner-mediastudio')
depends=('bash' 'ffmpeg' 'webkit2gtk-4.1' 'gtk3' 'gst-plugins-good' 'hicolor-icon-theme')
optdepends=('libva: VA-API hardware video encoding' 'nvidia-utils: NVIDIA NVENC hardware encoding')
options=('!strip' '!debug')
source=("${BUNDLE_BASE}.tar.gz")
sha256sums=('${DIGEST}')

package() {
	cd "\${srcdir}/${BUNDLE_BASE}"
	install -dm755 "\${pkgdir}/opt/${SLUG}"
	cp -a --no-preserve=ownership bin StudioRuntime "\${pkgdir}/opt/${SLUG}/"
	chmod -R a+rX "\${pkgdir}/opt/${SLUG}"
	for doc in LICENSE NOTICE; do
		if [ -f "\${doc}" ]; then
			install -Dm644 "\${doc}" "\${pkgdir}/usr/share/licenses/\${pkgname}/\${doc}"
		fi
	done
	if [ -f "README.md" ]; then
		install -Dm644 "README.md" "\${pkgdir}/usr/share/doc/\${pkgname}/README.md"
	fi
	install -dm755 "\${pkgdir}/usr/bin"
	ln -s "/opt/${SLUG}/bin/showrunner-studio" "\${pkgdir}/usr/bin/showrunner-studio"
	install -Dm644 "share/applications/${SLUG}.desktop" "\${pkgdir}/usr/share/applications/${SLUG}.desktop"
	for size in 48x48 128x128 256x256 512x512 1024x1024; do
		if [ -f "share/icons/hicolor/\${size}/apps/${SLUG}.png" ]; then
			install -Dm644 "share/icons/hicolor/\${size}/apps/${SLUG}.png" "\${pkgdir}/usr/share/icons/hicolor/\${size}/apps/${SLUG}.png"
		fi
	done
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
if [ "${SIGNED}" = "true" ] && [ -f "${TARBALL}.minisig" ]; then
	cp "${TARBALL}.minisig" "${RELEASE_LINUX_DIR}/showrunner-media-studio-${VERSION}-linux-${RELEASE_ARCH}.tar.gz.minisig"
	cp "${TARBALL}.minisig" "${RELEASE_LINUX_DIR}/showrunner-media-studio-linux-${RELEASE_ARCH}.tar.gz.minisig"
fi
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
