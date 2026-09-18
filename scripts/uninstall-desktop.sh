#!/usr/bin/env bash
# SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
set -euo pipefail

echo "=== Showrunner Media Studio Desktop Uninstaller ==="

# 1. Terminate running instances
echo "--- Step 1/3: Terminating active application instances ---"
pkill -f "Showrunner-MediaStudio" 2>/dev/null || true
pkill -f "laufey_webview" 2>/dev/null || true
sleep 1

# 2. Remove application bundles
echo "--- Step 2/3: Removing application bundles and shortcuts ---"
for APP_PATH in "/Applications/Showrunner-MediaStudio.app" "$HOME/Applications/Showrunner-MediaStudio.app"; do
    if [ -d "$APP_PATH" ]; then
        echo "Removing $APP_PATH..."
        rm -rf "$APP_PATH"
    fi
done

CLI_LAUNCHER="$HOME/.local/bin/showrunner-studio"
if [ -f "$CLI_LAUNCHER" ]; then
    echo "Removing CLI launcher $CLI_LAUNCHER..."
    rm -f "$CLI_LAUNCHER"
fi

# 3. Refresh macOS Launch Services
echo "--- Step 3/3: Unregistering Launch Services ---"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
    "$LSREGISTER" -u "/Applications/Showrunner-MediaStudio.app" 2>/dev/null || true
    "$LSREGISTER" -u "$HOME/Applications/Showrunner-MediaStudio.app" 2>/dev/null || true
fi

# 4. Optional purge
if [[ "${1:-}" == "--purge" ]]; then
    echo "Purging local media studio caches and state (~/.media-studio)..."
    rm -rf "$HOME/.media-studio"
fi

echo "=== Uninstallation Complete! ==="
