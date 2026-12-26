#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Turnkey non-developer installer for AIMVS Showrunner Media Studio (macOS Apple Silicon + Linux / Omarchy).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OS="$(uname -s)"
SITE_URL=""
ASSUME_YES=0

usage() {
  cat <<'USAGE'
AIMVS Showrunner Media Studio — Turnkey Setup (macOS Apple Silicon + Linux / Omarchy)

Usage:
  ./install-studio.sh [--site-url <https://your-showrunner.example>] [--yes]

Options:
  --site-url <url>   Optional Showrunner Cubi v2 URL to pre-configure as default
  --site <url>       Alias for --site-url
                     (validated and saved to ~/.config/showrunner-media-studio/env with chmod 600).
  --yes              Non-interactive mode (skip confirmation prompts).
  -h, --help         Show this help message.
USAGE
}

validate_site_url() {
  local url="$1"
  local https_re='^https://[^[:space:]"'\''`\\$;]+$'
  local loopback_re='^http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?(/[^[:space:]"'\''`\\$;]*)?$'
  if [[ "$url" =~ $https_re ]] || [[ "$url" =~ $loopback_re ]]; then
    return 0
  fi
  echo "Error: --site-url must start with https:// or be a loopback http://127.0.0.1 / http://localhost URL." >&2
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --site-url|--site)
      if [[ $# -lt 2 ]]; then
        echo "Error: $1 requires a URL value." >&2
        exit 2
      fi
      SITE_URL="$2"
      shift 2
      ;;
    --site-url=*|--site=*)
      SITE_URL="${1#*=}"
      shift
      ;;
    --yes|-y)
      ASSUME_YES=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown option '$1'. Run './install-studio.sh --help' for usage." >&2
      exit 2
      ;;
  esac
done

echo "=== AIMVS Showrunner Media Studio — Turnkey Setup (${OS} / $(uname -m)) ==="

if [[ "${OS}" == "Linux" ]]; then
  bash "${REPO_ROOT}/desktop/package/check-gstreamer.sh"
fi

save_site_url() {
  CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
  CONFIG_DIR="${CONFIG_HOME}/showrunner-media-studio"
  ENV_FILE="${CONFIG_DIR}/env"
  mkdir -p "${CONFIG_DIR}"
  chmod 700 "${CONFIG_DIR}"
  tmp_env="${ENV_FILE}.$$.tmp"
  if [[ -f "${ENV_FILE}" && ! -L "${ENV_FILE}" && -O "${ENV_FILE}" ]]; then
    grep -vE '^[[:space:]]*(export[[:space:]]+)?SHOWRUNNER_BASE_URL[[:space:]]*=' "${ENV_FILE}" > "${tmp_env}" || true
  else
    : > "${tmp_env}"
  fi
  printf "SHOWRUNNER_BASE_URL='%s'\n" "${SITE_URL}" >> "${tmp_env}"
  chmod 600 "${tmp_env}"
  mv "${tmp_env}" "${ENV_FILE}"
  echo "✓ Saved Showrunner Cubi v2 URL to ${ENV_FILE} (chmod 600)"
}

if [[ -n "$SITE_URL" ]]; then
  validate_site_url "$SITE_URL"
  SITE_URL="${SITE_URL%/}"
  export SHOWRUNNER_BASE_URL="${SITE_URL}"
  if [[ "${OS}" != "Linux" ]]; then
    save_site_url
  fi
fi

command -v node >/dev/null 2>&1 || { echo "Error: Node.js >= 22.19.0 is required (https://nodejs.org)." >&2; exit 1; }
command -v pnpm >/dev/null 2>&1 || { echo "Error: pnpm is required (https://pnpm.io)." >&2; exit 1; }
if command -v ffmpeg >/dev/null 2>&1; then
  if ! ffmpeg -hide_banner -filters 2>/dev/null | grep -q '\bdrawtext\b'; then
    echo "Warning: ffmpeg found, but the drawtext filter is missing (branding overlays require libfreetype)." >&2
  fi
else
  echo "Warning: ffmpeg not found on PATH. Install ffmpeg for local branding/compilation." >&2
fi
if [[ "${OS}" == "Linux" ]]; then
  command -v deno >/dev/null 2>&1 || { echo "Error: Deno 2.x is required to build the Linux / Omarchy desktop shell (pacman -S deno)." >&2; exit 1; }
  if command -v ldconfig >/dev/null 2>&1 && ! ldconfig -p 2>/dev/null | grep -q 'libwebkit2gtk-4\.1\.so'; then
    echo "Warning: WebKitGTK 4.1 (libwebkit2gtk-4.1) was not detected. On Arch / Omarchy run: sudo pacman -S webkit2gtk-4.1 gtk3" >&2
  fi
fi

cd "${REPO_ROOT}"
echo "1/3 Installing dependencies..."
pnpm install --frozen-lockfile

echo "2/3 Building & verifying self-contained StudioRuntime..."
pnpm run desktop:runtime

if [[ "${OS}" == "Darwin" ]]; then
  echo "3/3 Building & installing macOS Apple Silicon app/DMG..."
  if [[ -x "${REPO_ROOT}/scripts/install-desktop.sh" ]]; then
    pnpm run desktop:install:mac
  else
    pnpm run package:macos
  fi
elif [[ "${OS}" == "Linux" ]]; then
  echo "3/3 Building & installing Linux / Omarchy desktop launcher..."
  if [[ -x "${REPO_ROOT}/scripts/desktop-installer.mjs" ]] || [[ -f "${REPO_ROOT}/scripts/desktop-installer.mjs" ]]; then
    # The installer owns the final settings write while rollback is still possible.
    install_args=()
    if [[ -n "$SITE_URL" ]]; then
      install_args+=(--site-url "${SITE_URL}")
    fi
    pnpm run desktop:install "${install_args[@]}"
  elif [[ -n "$SITE_URL" ]]; then
    echo "Error: Linux desktop installer required to save --site-url." >&2
    exit 1
  else
    pnpm run package:linux
  fi
else
  echo "3/3 Build complete! Run 'pnpm run dev' (or '.\scripts\install-desktop.ps1' on Windows) to launch."
fi

if [[ "${ASSUME_YES}" = "1" ]]; then
  echo "✓ Non-interactive setup complete."
fi
