#!/usr/bin/env python3
import hashlib
import json
import os
import socketserver
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Intentional Cloudflare Container ephemeral-disk and 9-minute full-decode inspection
# cap for short-form generated video clips (not desktop Studio / DJ-set intake).
# Keep synchronized with workers/quality/index.ts and the pinned container image
# digest in wrangler.quality.jsonc.
MAX_MEDIA_BYTES = 100 * 1024 * 1024
PROCESS_TIMEOUT_SECONDS = 9 * 60


def rational(value):
    if not value or value == "0/0":
        return 0.0
    numerator, separator, denominator = str(value).partition("/")
    result = float(numerator) / float(denominator if separator else 1)
    return result if result > 0 else 0.0


def run(command):
    return subprocess.run(
        command,
        check=True,
        capture_output=True,
        text=True,
        timeout=PROCESS_TIMEOUT_SECONDS,
    )


def inspect_media(path):
    probe = run(
        [
            "ffprobe",
            "-v",
            "error",
            "-count_frames",
            "-print_format",
            "json",
            "-show_streams",
            "-show_format",
            path,
        ]
    )
    parsed = json.loads(probe.stdout)
    streams = parsed.get("streams") or []
    video = next((stream for stream in streams if stream.get("codec_type") == "video"), None)
    audios = [stream for stream in streams if stream.get("codec_type") == "audio"]
    if not video:
        raise ValueError("video_stream_missing")
    duration = float((parsed.get("format") or {}).get("duration") or video.get("duration") or 0)
    frame_rate = rational(video.get("avg_frame_rate") or video.get("r_frame_rate"))
    decoded_frames = int(video.get("nb_read_frames") or video.get("nb_frames") or 0)
    if duration <= 0 or frame_rate <= 0 or decoded_frames <= 0:
        raise ValueError("complete_frame_evidence_missing")
    format_names = set(str((parsed.get("format") or {}).get("format_name") or "").split(","))
    container = "mp4" if {"mov", "mp4"}.intersection(format_names) else "unknown"

    run(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-v",
            "error",
            "-xerror",
            "-err_detect",
            "explode",
            "-i",
            path,
            "-map",
            "0:v",
            "-map",
            "0:a?",
            "-f",
            "null",
            "-",
        ]
    )
    return {
        "container": container,
        "contentType": "video/mp4" if container == "mp4" else "application/octet-stream",
        "videoCodec": str(video.get("codec_name") or "unknown"),
        "pixelFormat": str(video.get("pix_fmt") or "unknown"),
        "audioCodec": str(audios[0].get("codec_name") if audios else "none"),
        "width": int(video.get("width") or 0),
        "height": int(video.get("height") or 0),
        "durationSeconds": duration,
        "framesPerSecond": frame_rate,
        "decodedFrameCount": decoded_frames,
        "audioStreamCount": len(audios),
        "containerIntegrity": "verified",
        "decodeIntegrity": "verified",
        "corruptionDetected": False,
        "truncationDetected": False,
    }


print("quality-inspector boot: probing ffmpeg", flush=True)
FFMPEG_VERSION = run(["ffmpeg", "-version"]).stdout.splitlines()[0].strip()
print(f"quality-inspector boot: ffmpeg ready ({FFMPEG_VERSION})", flush=True)


class InspectorServer(ThreadingHTTPServer):
    # HTTPServer.server_bind() calls socket.getfqdn(host), a reverse-DNS
    # lookup that can stall tens of seconds on hosts whose resolver hangs
    # (measured: GH macos-latest, 2026-09-05 — the bind-confirmed boot print
    # never fired while raw-socket binds completed instantly). The inspector
    # serves loopback/container callers under no hostname, so skip the tax.
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name = host or "inspector"
        self.server_port = port


class Handler(BaseHTTPRequestHandler):
    server_version = "media-studio-quality-inspector/1.0"

    def do_POST(self):
        if self.path != "/inspect":
            self.send_error(404)
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(400, "invalid_content_length")
            return
        if content_length <= 0 or content_length > MAX_MEDIA_BYTES:
            self.send_error(413, "media_size_rejected")
            return

        digest = hashlib.sha256()
        byte_length = 0
        path = None
        try:
            with tempfile.NamedTemporaryFile(prefix="quality-", suffix=".mp4", delete=False) as media:
                path = media.name
                remaining = content_length
                while remaining:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ValueError("request_body_truncated")
                    remaining -= len(chunk)
                    byte_length += len(chunk)
                    digest.update(chunk)
                    media.write(chunk)
            inspection = inspect_media(path)
            response = {
                "computedSha256": digest.hexdigest(),
                "byteLength": byte_length,
                "inspection": inspection,
                "inspector": {
                    "id": "ffmpeg-full-decode-container",
                    "version": FFMPEG_VERSION,
                },
            }
            body = json.dumps(response, separators=(",", ":")).encode("utf-8")
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ValueError, json.JSONDecodeError):
            self.send_error(422, "technical_quality_failed")
        finally:
            if path:
                try:
                    os.unlink(path)
                except FileNotFoundError:
                    pass

    def log_message(self, format, *args):
        print("quality-inspector", format % args, flush=True)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    # Containers keep the default 0.0.0.0; loopback-only callers (the CI unit
    # test, local tooling) pass BIND_HOST=127.0.0.1.
    bind_host = os.environ.get("BIND_HOST", "0.0.0.0")
    server = InspectorServer((bind_host, port), Handler)
    print(f"quality-inspector boot: bound {bind_host}:{port}", flush=True)
    server.serve_forever()
