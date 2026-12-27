#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Check the same GStreamer registry WebKitGTK will use, including GST_PLUGIN_PATH.
set -euo pipefail

if ! command -v gst-inspect-1.0 >/dev/null 2>&1; then
	echo "GStreamer unverified. Install gstreamer (Arch) or gstreamer1.0-tools (Debian/Ubuntu) to check autoaudiosink and scaletempo." >&2
	exit 0
fi

if ! gst-inspect-1.0 autoaudiosink >/dev/null 2>&1; then
	echo "GStreamer autoaudiosink unavailable. WebKitGTK can open a blank window. Install gst-plugins-good (Arch/Omarchy) or gstreamer1.0-plugins-good (Debian/Ubuntu)." >&2
	exit 1
fi

if ! gst-inspect-1.0 scaletempo >/dev/null 2>&1; then
	echo "GStreamer scaletempo unavailable. For playback speed control install gst-plugins-good (Arch/Omarchy) or gstreamer1.0-plugins-good (Debian/Ubuntu)." >&2
elif [[ "${1:-}" == "--status" ]]; then
	echo "GStreamer:    autoaudiosink and scaletempo OK"
fi
