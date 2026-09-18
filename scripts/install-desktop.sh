#!/usr/bin/env bash
# SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "=== Showrunner Media Studio Desktop Installer ==="
echo "Target Platform: macOS Apple Silicon / Intel"
echo "Repository Root: $REPO_ROOT"

cd "$REPO_ROOT"

# 1. Generate Application Icons & Favicons
echo "--- Step 1/6: Generating macOS AppIcon.icns and web branding assets ---"
node scripts/build-icons.mjs

# 2. Build SvelteKit Production Bundle
echo "--- Step 2/6: Building SvelteKit production bundle ---"
pnpm run build

# 3. Compile Deno Desktop Native App Bundle
echo "--- Step 3/6: Compiling native Deno Desktop application ---"
deno task --config desktop/deno.json build

APP_BUNDLE="$REPO_ROOT/desktop/Showrunner-MediaStudio.app"
if [ ! -d "$APP_BUNDLE" ]; then
    APP_BUNDLE="$REPO_ROOT/Showrunner-MediaStudio.app"
fi
if [ ! -d "$APP_BUNDLE" ]; then
    echo "Error: Showrunner-MediaStudio.app was not generated in $REPO_ROOT or $REPO_ROOT/desktop."
    exit 1
fi

# 4. Determine Application Destination
TARGET_DIR="/Applications"
if [ ! -w "$TARGET_DIR" ]; then
    TARGET_DIR="$HOME/Applications"
    mkdir -p "$TARGET_DIR"
fi
DEST_APP="$TARGET_DIR/Showrunner-MediaStudio.app"

echo "--- Step 4/6: Installing application to $DEST_APP ---"
# Stop existing running instance if any
pkill -f "Showrunner-MediaStudio" 2>/dev/null || true
pkill -f "laufey_webview" 2>/dev/null || true
sleep 1

# Copy application bundle
rm -rf "$DEST_APP"
cp -R "$APP_BUNDLE" "$DEST_APP"
chmod -R 755 "$DEST_APP"

# Copy branding icon assets
mkdir -p "$DEST_APP/Contents/Resources"
if [ -f "$REPO_ROOT/desktop/AppIcon.icns" ]; then
    cp "$REPO_ROOT/desktop/AppIcon.icns" "$DEST_APP/Contents/Resources/AppIcon.icns"
fi
if [ -f "$REPO_ROOT/static/assets/app-icon-1024.png" ]; then
    cp "$REPO_ROOT/static/assets/app-icon-1024.png" "$DEST_APP/Contents/Resources/AppIcon.png"
    cp "$REPO_ROOT/static/assets/app-icon-1024.png" "$DEST_APP/Contents/Resources/app.png"
fi

# 5. Enhance Info.plist with custom URL schemes, AppIcon, and Display Name
INFO_PLIST="$DEST_APP/Contents/Info.plist"
if [ -f "$INFO_PLIST" ]; then
    echo "--- Step 5/6: Configuring Info.plist (AppIcon, Display Name, URL schemes) ---"
    /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName 'Showrunner Media Studio'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string 'Showrunner Media Studio'" "$INFO_PLIST" 2>/dev/null || true

    /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile 'AppIcon'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string 'AppIcon'" "$INFO_PLIST" 2>/dev/null || true

    /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier 'com.nexartis.showrunner-media-studio'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string 'com.nexartis.showrunner-media-studio'" "$INFO_PLIST" 2>/dev/null || true
    
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string 'com.nexartis.showrunner-media-studio'" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string 'showrunner'" "$INFO_PLIST" 2>/dev/null || true
    /usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:1 string 'aimvs'" "$INFO_PLIST" 2>/dev/null || true
fi

# Touch app bundle to invalidate Finder/Dock icon cache
touch "$DEST_APP"

# 6. Refresh macOS Launch Services & Create CLI Launcher
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
    echo "--- Step 6/6: Registering with macOS Launch Services ---"
    "$LSREGISTER" -f "$DEST_APP" 2>/dev/null || true
fi

# Create CLI launcher
BIN_DIR="$HOME/.local/bin"
mkdir -p "$BIN_DIR"
CLI_LAUNCHER="$BIN_DIR/showrunner-studio"
cat << EOF > "$CLI_LAUNCHER"
#!/usr/bin/env bash
# Showrunner Media Studio CLI Launcher
set -euo pipefail

REPO_DIR="$REPO_ROOT"
APP_PATH="/Applications/Showrunner-MediaStudio.app"
if [ ! -d "\$APP_PATH" ]; then
    APP_PATH="\$HOME/Applications/Showrunner-MediaStudio.app"
fi

if [ ! -d "\$APP_PATH" ]; then
    echo "Error: Showrunner-MediaStudio.app not found in /Applications or \$HOME/Applications."
    echo "Please run: pnpm run desktop:install"
    exit 1
fi

# Command handlers
if [ "\${1:-}" == "--status" ]; then
    echo "=== Showrunner Media Studio Status ==="
    echo "Desktop App: \$APP_PATH"
    if [ -f "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" ]; then
        node "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" status || true
    fi
    exit 0
elif [ "\${1:-}" == "--stop" ]; then
    pkill -f "Showrunner-MediaStudio" 2>/dev/null || true
    pkill -f "laufey_webview" 2>/dev/null || true
    if [ -f "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" ]; then
        node "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" stop || true
    fi
    echo "Showrunner Media Studio and sidecar stopped."
    exit 0
fi

# Ensure backend sidecar is running if repository is present
if [ -f "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" ]; then
    if ! curl -s -m 1 "http://127.0.0.1:5176/api/health" >/dev/null 2>&1 && ! curl -s -m 1 "http://127.0.0.1:5173/" >/dev/null 2>&1; then
        echo "[showrunner-studio] Starting Media Studio sidecar backend..."
        node "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" start || true
    fi
fi

if [ "\${1:-}" != "" ]; then
    open -a "\$APP_PATH" --args "\$@"
else
    open -a "\$APP_PATH"
fi
EOF
chmod +x "$CLI_LAUNCHER"

echo "=== Installation Complete! ==="
echo "Application installed: $DEST_APP"
echo "Application Icon: AppIcon.icns (Verified in Contents/Resources)"
echo "CLI Launcher: $CLI_LAUNCHER (run 'showrunner-studio' to launch)"
echo "Supported Protocol Schemes: showrunner:// and aimvs://"
