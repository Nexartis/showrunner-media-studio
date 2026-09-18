#!/usr/bin/env bash
# SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "=== Showrunner Media Studio Desktop Installer ==="
echo "Target Platform: macOS Apple Silicon / Intel"
echo "Repository Root: $REPO_ROOT"

cd "$REPO_ROOT"

# 1. Build SvelteKit Production Bundle
echo "--- Step 1/5: Building SvelteKit production bundle ---"
pnpm run build

# 2. Compile Deno Desktop Native App Bundle
echo "--- Step 2/5: Compiling native Deno Desktop application ---"
deno task --config desktop/deno.json build

APP_BUNDLE="$REPO_ROOT/desktop/Showrunner-MediaStudio.app"
if [ ! -d "$APP_BUNDLE" ]; then
    APP_BUNDLE="$REPO_ROOT/Showrunner-MediaStudio.app"
fi
if [ ! -d "$APP_BUNDLE" ]; then
    echo "Error: Showrunner-MediaStudio.app was not generated in $REPO_ROOT or $REPO_ROOT/desktop."
    exit 1
fi

# 3. Determine Application Destination
TARGET_DIR="/Applications"
if [ ! -w "$TARGET_DIR" ]; then
    TARGET_DIR="$HOME/Applications"
    mkdir -p "$TARGET_DIR"
fi
DEST_APP="$TARGET_DIR/Showrunner-MediaStudio.app"

echo "--- Step 3/5: Installing application to $DEST_APP ---"
# Stop existing running instance if any
pkill -f "Showrunner-MediaStudio" 2>/dev/null || true
pkill -f "laufey_webview" 2>/dev/null || true
sleep 1

# Copy application bundle
rm -rf "$DEST_APP"
cp -R "$APP_BUNDLE" "$DEST_APP"
chmod -R 755 "$DEST_APP"

# Copy branding icon if available
mkdir -p "$DEST_APP/Contents/Resources"
if [ -f "$REPO_ROOT/static/assets/ai-logo-coral.png" ]; then
    cp "$REPO_ROOT/static/assets/ai-logo-coral.png" "$DEST_APP/Contents/Resources/app.png"
    cp "$REPO_ROOT/static/assets/ai-logo-coral.png" "$DEST_APP/Contents/Resources/AppIcon.png"
fi

# 4. Enhance Info.plist with custom URL schemes & Display Name
INFO_PLIST="$DEST_APP/Contents/Info.plist"
if [ -f "$INFO_PLIST" ]; then
    echo "--- Step 4/5: Registering showrunner:// and aimvs:// URL schemes ---"
    /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName 'Showrunner Media Studio'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string 'Showrunner Media Studio'" "$INFO_PLIST" 2>/dev/null || true
    
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string 'com.nexartis.showrunner-media-studio'" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string 'showrunner'" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:1 string 'aimvs'" "$INFO_PLIST" 2>/dev/null || true
fi

# Refresh macOS Launch Services
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
    echo "--- Step 5/5: Registering with macOS Launch Services ---"
    "$LSREGISTER" -f "$DEST_APP" 2>/dev/null || true
fi

# Create CLI symlink
BIN_DIR="$HOME/.local/bin"
mkdir -p "$BIN_DIR"
CLI_LAUNCHER="$BIN_DIR/showrunner-studio"
cat << 'EOF' > "$CLI_LAUNCHER"
#!/usr/bin/env bash
open -a "Showrunner-MediaStudio" "$@"
EOF
chmod +x "$CLI_LAUNCHER"

echo "=== Installation Complete! ==="
echo "Application installed: $DEST_APP"
echo "CLI Launcher created: $CLI_LAUNCHER (run 'showrunner-studio' to launch)"
echo "Supported Protocol Schemes: showrunner:// and aimvs://"
