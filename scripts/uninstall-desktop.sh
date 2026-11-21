#!/usr/bin/env bash
# SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "=== Showrunner Media Studio Desktop Uninstaller ==="

# 1. Stop only exact installed app executables; never match arbitrary webviews.
echo "--- Step 1/4: Stopping owned application and sidecar instances ---"
for APP_PATH in "/Applications/Showrunner-MediaStudio.app" "$HOME/Applications/Showrunner-MediaStudio.app"; do
    if [ -d "$APP_PATH" ]; then
        node "$SCRIPT_DIR/desktop-app-lifecycle.mjs" stop "$APP_PATH"
    fi
done
if [ -f "$REPO_ROOT/scripts/sidecar-lifecycle.mjs" ]; then
    node "$REPO_ROOT/scripts/sidecar-lifecycle.mjs" stop
fi

# 2. Preserve each removed bundle outside its registered .app name.
echo "--- Step 2/4: Archiving installed application bundles ---"
REMOVED_COUNT=0
for APP_PATH in "/Applications/Showrunner-MediaStudio.app" "$HOME/Applications/Showrunner-MediaStudio.app"; do
    if [ -d "$APP_PATH" ]; then
        node "$SCRIPT_DIR/desktop-app-lifecycle.mjs" archive "$APP_PATH"
        REMOVED_COUNT=$((REMOVED_COUNT + 1))
    fi
done
if [ "$REMOVED_COUNT" -eq 0 ]; then
    echo "No installed application bundles found in /Applications or $HOME/Applications."
fi

# 3. Remove CLI launcher
echo "--- Step 3/4: Removing CLI launcher ---"
CLI_LAUNCHER="$HOME/.local/bin/showrunner-studio"
if [ -f "$CLI_LAUNCHER" ]; then
    echo "Removing CLI launcher at $CLI_LAUNCHER..."
    rm -f "$CLI_LAUNCHER"
fi

# 4. Unregister from macOS Launch Services
echo "--- Step 4/4: Unregistering Launch Services & cleaning registrations ---"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
    "$LSREGISTER" -u "/Applications/Showrunner-MediaStudio.app" 2>/dev/null || true
    "$LSREGISTER" -u "$HOME/Applications/Showrunner-MediaStudio.app" 2>/dev/null || true
fi

# 5. Optional cache & runtime state purge
if [[ "${1:-}" == "--purge" ]]; then
    echo "Purging local media studio caches and state (~/.media-studio and .sidecar)..."
    rm -rf "$HOME/.media-studio"
    rm -rf "$REPO_ROOT/.sidecar"
fi

echo "=== Uninstallation Complete! ==="
