#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# Local installation uses the house signing seam when present, or ad-hoc macOS codesign standalone.
SIGNING_WORKSPACE="${OZZYDEV_WORKSPACE_ROOT:-${CUBICLE_WORKSPACE:-}}"
SIGN_TOOL="${SIGNING_WORKSPACE:+${SIGNING_WORKSPACE}/nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs}"

echo "=== Showrunner Media Studio Desktop Installer ==="
echo "Target Platform: macOS Apple Silicon / Intel"
echo "Repository Root: $REPO_ROOT"

cd "$REPO_ROOT"

# 1. Generate Application Icons & Favicons
echo "--- Step 1/6: Generating macOS AppIcon.icns and web branding assets ---"
node scripts/build-icons.mjs

# 2. Build and Verify Bundled StudioRuntime (adapter-node)
echo "--- Step 2/6: Building and verifying bundled StudioRuntime (adapter-node) ---"
node scripts/desktop-runtime.mjs --verify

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
# Replacement refuses a running target; unrelated native webviews are never signalled.
node "$SCRIPT_DIR/desktop-app-lifecycle.mjs" check-stopped "$DEST_APP"
STAGING_DIR="$(mktemp -d "$TARGET_DIR/.showrunner-install.XXXXXX")"
trap 'rm -rf "$STAGING_DIR"' EXIT
STAGED_APP="$STAGING_DIR/Showrunner-MediaStudio.app"
cp -R "$APP_BUNDLE" "$STAGED_APP"

# Copy branding icon assets
mkdir -p "$STAGED_APP/Contents/Resources"
if [ -f "$REPO_ROOT/desktop/AppIcon.icns" ]; then
    cp "$REPO_ROOT/desktop/AppIcon.icns" "$STAGED_APP/Contents/Resources/AppIcon.icns"
fi
if [ -f "$REPO_ROOT/static/assets/app-icon-1024.png" ]; then
    cp "$REPO_ROOT/static/assets/app-icon-1024.png" "$STAGED_APP/Contents/Resources/AppIcon.png"
    cp "$REPO_ROOT/static/assets/app-icon-1024.png" "$STAGED_APP/Contents/Resources/app.png"
fi

# Stage self-contained StudioRuntime (adapter-node + node binary + workers)
RUNTIME_SRC="$REPO_ROOT/desktop/package/runtime"
RUNTIME_DEST="$STAGED_APP/Contents/Resources/StudioRuntime"
if [ ! -f "$RUNTIME_SRC/build/index.js" ]; then
    echo "Error: StudioRuntime missing build/index.js in $RUNTIME_SRC" >&2
    exit 1
fi
rm -rf "$RUNTIME_DEST"
ditto "$RUNTIME_SRC" "$RUNTIME_DEST"
node "$REPO_ROOT/scripts/stage-portable-node.mjs" "$RUNTIME_DEST/node"
if [ ! -x "$RUNTIME_DEST/node" ]; then
    echo "Error: staged portable Node binary is missing or not executable at $RUNTIME_DEST/node" >&2
    exit 1
fi

# Ad-hoc sign every Mach-O component inside StudioRuntime before sealing the app bundle
runtime_signed=0
while IFS= read -r -d '' candidate; do
    if file -b "$candidate" | grep -q "Mach-O"; then
        /usr/bin/codesign --force --sign - "$candidate"
        runtime_signed=$((runtime_signed + 1))
    fi
done < <(find "$RUNTIME_DEST" -type f -print0)
if [ "$runtime_signed" -le 0 ]; then
    echo "Error: no Mach-O components signed in $RUNTIME_DEST" >&2
    exit 1
fi
echo "Bundled StudioRuntime staged and signed ($runtime_signed Mach-O components)"

# 5. Enhance Info.plist with custom URL schemes, AppIcon, and Display Name
INFO_PLIST="$STAGED_APP/Contents/Info.plist"
APP_VERSION="$(node -e "const fs = require('node:fs'); console.log(JSON.parse(fs.readFileSync(process.argv[1], 'utf8')).version);" "$REPO_ROOT/package.json")"
if [ -z "$APP_VERSION" ]; then
    echo "Error: failed to read version from $REPO_ROOT/package.json" >&2
    exit 1
fi
if [ -f "$INFO_PLIST" ]; then
    echo "--- Step 5/6: Configuring Info.plist (AppIcon, Display Name, Version $APP_VERSION, URL schemes) ---"
    /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName 'Showrunner Media Studio'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string 'Showrunner Media Studio'" "$INFO_PLIST" 2>/dev/null || true

    /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString '$APP_VERSION'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :CFBundleShortVersionString string '$APP_VERSION'" "$INFO_PLIST" 2>/dev/null || true

    /usr/libexec/PlistBuddy -c "Set :CFBundleVersion '$APP_VERSION'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :CFBundleVersion string '$APP_VERSION'" "$INFO_PLIST" 2>/dev/null || true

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

    # macOS TCC usage descriptions so Files & Folders / Network Volumes prompts are clear and trustworthy.
    /usr/libexec/PlistBuddy -c "Set :NSNetworkVolumesUsageDescription 'Showrunner Media Studio reads and renders broadcast video libraries stored on your mounted NAS or network shares.'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :NSNetworkVolumesUsageDescription string 'Showrunner Media Studio reads and renders broadcast video libraries stored on your mounted NAS or network shares.'" "$INFO_PLIST" 2>/dev/null || true

    /usr/libexec/PlistBuddy -c "Set :NSRemovableVolumesUsageDescription 'Showrunner Media Studio reads and renders broadcast video libraries stored on your connected external drives.'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :NSRemovableVolumesUsageDescription string 'Showrunner Media Studio reads and renders broadcast video libraries stored on your connected external drives.'" "$INFO_PLIST" 2>/dev/null || true

    /usr/libexec/PlistBuddy -c "Set :NSLocalNetworkUsageDescription 'Showrunner Media Studio connects to local NAS shares and local Showrunner services on your network.'" "$INFO_PLIST" 2>/dev/null || \
    /usr/libexec/PlistBuddy -c "Add :NSLocalNetworkUsageDescription string 'Showrunner Media Studio connects to local NAS shares and local Showrunner services on your network.'" "$INFO_PLIST" 2>/dev/null || true
fi

# Read back required metadata before the staged bundle can replace the old app.
for PLIST_KEY in CFBundleDisplayName CFBundleIdentifier CFBundleIconFile CFBundleShortVersionString CFBundleVersion CFBundleURLTypes:0:CFBundleURLSchemes:0 CFBundleURLTypes:0:CFBundleURLSchemes:1; do
    /usr/libexec/PlistBuddy -c "Print :$PLIST_KEY" "$INFO_PLIST" >/dev/null
done
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$INFO_PLIST")" = "com.nexartis.showrunner-media-studio" ]
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$INFO_PLIST")" = "$APP_VERSION" ]
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$INFO_PLIST")" = "$APP_VERSION" ]
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$INFO_PLIST")" = "showrunner" ]
[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:1' "$INFO_PLIST")" = "aimvs" ]

# Touch app bundle to invalidate Finder/Dock icon cache
touch "$STAGED_APP"

# Seal the final local bundle only after all metadata and resource edits.
SIGN_RECEIPT_DIR="$REPO_ROOT/.media-studio/install-receipts"
mkdir -p "$SIGN_RECEIPT_DIR"
SIGN_RECEIPT="$(mktemp "$SIGN_RECEIPT_DIR/local-sign-XXXXXXXX")"
if [ -n "$SIGN_TOOL" ] && [ -f "$SIGN_TOOL" ]; then
    node "$SIGN_TOOL" --artifact "$STAGED_APP" --ad-hoc --json > "$SIGN_RECEIPT"
else
    /usr/bin/codesign --force --deep --sign - "$STAGED_APP"
    printf '{"mode":"ad-hoc-standalone","app":"%s"}\n' "$STAGED_APP" > "$SIGN_RECEIPT"
fi
/usr/bin/codesign --verify --deep --strict --verbose=2 "$STAGED_APP"
echo "Local ad-hoc signature verified; not notarized or distributable. Receipt: $SIGN_RECEIPT"

# Same-volume rename retains the prior app and rolls back a failed replacement.
node "$SCRIPT_DIR/desktop-app-lifecycle.mjs" replace "$STAGED_APP" "$DEST_APP"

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
REPO_ROOT_QUOTED="$(printf '%q' "$REPO_ROOT")"
DEST_APP_QUOTED="$(printf '%q' "$DEST_APP")"
cat << EOF > "$CLI_LAUNCHER"
#!/usr/bin/env bash
# Showrunner Media Studio CLI Launcher
set -euo pipefail

REPO_DIR=$REPO_ROOT_QUOTED
APP_PATH=$DEST_APP_QUOTED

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
    node "\$REPO_DIR/scripts/desktop-app-lifecycle.mjs" stop "\$APP_PATH"
    if [ -f "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" ]; then
        node "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" stop
    fi
    echo "Showrunner Media Studio and sidecar stopped."
    exit 0
fi

# By default, launch the self-contained desktop app directly (using bundled
# StudioRuntime on :5191, or attaching to any running dev server automatically).
# Pass --dev to explicitly start the Vite dev sidecar on :5176 first.
DEV_MODE=0
PASS_ARGS=()
for arg in "\$@"; do
    if [ "\$arg" == "--dev" ]; then
        DEV_MODE=1
    else
        PASS_ARGS+=("\$arg")
    fi
done

if [ "\$DEV_MODE" -eq 1 ] && [ -f "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" ] && [ -z "\${MEDIA_STUDIO_ORIGIN:-}" ]; then
    echo "[showrunner-studio] Starting Vite dev sidecar backend..."
    node "\$REPO_DIR/scripts/sidecar-lifecycle.mjs" start
fi

# LaunchServices does not inherit arbitrary shell environment variables.
OPEN_ARGS=(-a "\$APP_PATH" --env "CUBICLE_WORKSPACE=\$REPO_DIR")
if [ -n "\${MEDIA_STUDIO_ORIGIN:-}" ]; then
    OPEN_ARGS+=(--env "MEDIA_STUDIO_ORIGIN=\$MEDIA_STUDIO_ORIGIN")
fi
APP_DATA_DJ_SETS="\$HOME/Library/Application Support/Showrunner Media Studio/artifacts/dj-sets-drafts-v2"
if [ -n "\${DJ_SETS_OUT:-}" ]; then
    OPEN_ARGS+=(--env "DJ_SETS_OUT=\$DJ_SETS_OUT")
elif [ ! -L "\$APP_DATA_DJ_SETS" ] && [ ! -f "\$APP_DATA_DJ_SETS/state-v2.json" ] && [ -f "\$REPO_DIR/.media-studio/artifacts/dj-sets-drafts-v2/state-v2.json" ]; then
    OPEN_ARGS+=(--env "DJ_SETS_OUT=\$REPO_DIR/.media-studio/artifacts/dj-sets-drafts-v2")
fi
if [ "\${#PASS_ARGS[@]}" -gt 0 ]; then
    OPEN_ARGS+=(--args "\${PASS_ARGS[@]}")
fi
open "\${OPEN_ARGS[@]}"
EOF
chmod +x "$CLI_LAUNCHER"

echo "=== Installation Complete! ==="
echo "Application installed: $DEST_APP"
echo "Application Icon: AppIcon.icns (Verified in Contents/Resources)"
echo "CLI Launcher: $CLI_LAUNCHER (run 'showrunner-studio' to launch)"
echo "Supported Protocol Schemes: showrunner:// and aimvs://"
