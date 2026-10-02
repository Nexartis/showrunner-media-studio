// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { join } from "node:path";
import {
  createNativeRenderPolicy,
  executeNativeCompilation,
  type NativeRenderRequest,
} from "./render-bridge.ts";

export interface ServerOptions {
  studioOrigin: string;
  desktopOrigin?: string;
  workspaceRoot?: string;
  fontFile?: string;
}

function isLoopback(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

function loopbackOriginForPort(
  origin: URL,
  port?: string,
  alternatePort?: string,
): boolean {
  if (!isLoopback(origin.hostname)) return false;
  const p = origin.port || (origin.protocol === "https:" ? "443" : "80");
  if (port && p === port) return true;
  if (alternatePort && p === alternatePort) return true;
  return false;
}

export function createDesktopHandler(
  options: ServerOptions,
): (req: Request) => Promise<Response> {
  const studioOrigin = new URL(options.studioOrigin).origin;
  const desktopOrigin = new URL(
    options.desktopOrigin ?? "http://127.0.0.1:5180",
  );
  const desktopPort = desktopOrigin.port;

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);

    // Host header verification for DNS rebinding protection
    const hostHeader = req.headers.get("host");
    if (hostHeader) {
      let requestedHost: URL;
      try {
        requestedHost = new URL(`http://${hostHeader}`);
      } catch {
        return new Response("Malformed host header", { status: 400 });
      }
      if (!loopbackOriginForPort(requestedHost, desktopPort, url.port)) {
        return new Response("Invalid host header", { status: 403 });
      }
    }

    // Origin header verification for CSRF/cross-origin protection
    const originHeader = req.headers.get("origin");
    if (originHeader) {
      try {
        const originUrl = new URL(originHeader);
        const allowedOrigin = originUrl.origin === studioOrigin ||
          loopbackOriginForPort(originUrl, desktopPort, url.port);
        if (!allowedOrigin) {
          return new Response("Forbidden origin", { status: 403 });
        }
      } catch {
        return new Response("Malformed origin header", { status: 400 });
      }
    }

    // CORS preflight handling
    if (req.method === "OPTIONS") {
      const headers = new Headers({
        "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
        "access-control-allow-headers":
          "content-type, authorization, x-requested-with",
        "access-control-max-age": "86400",
      });
      if (originHeader) {
        headers.set("access-control-allow-origin", originHeader);
      }
      return new Response(null, {
        status: 204,
        headers,
      });
    }

    // 1. Health Probe
    if (url.pathname === "/health") {
      const headers = new Headers({ "content-type": "application/json" });
      if (originHeader) {
        headers.set("access-control-allow-origin", originHeader);
      }
      return new Response(
        JSON.stringify({
          ok: true,
          service: "showrunner-media-studio-desktop",
          platform: Deno.build.os,
          arch: Deno.build.arch,
          videotoolbox_accelerated: Deno.build.os === "darwin",
          targetOrigin: options.studioOrigin,
        }),
        { headers },
      );
    }

    // 2. Hardware Compilation Execution Bridge
    if (
      url.pathname === "/api/compilation/native-render" && req.method === "POST"
    ) {
      const headers = new Headers({ "content-type": "application/json" });
      if (originHeader) {
        headers.set("access-control-allow-origin", originHeader);
      }
      try {
        const body = (await req.json()) as NativeRenderRequest;
        const result = await executeNativeCompilation(
          body,
          options.fontFile,
          createNativeRenderPolicy(options.workspaceRoot),
        );
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers,
        });
      } catch (err) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
          { status: 500, headers },
        );
      }
    }

    // 2b. Protocol Deep-Link Handler (showrunner:// and aimvs://)
    if (url.pathname === "/open" || url.pathname === "/protocol") {
      const rawTarget = url.searchParams.get("url") ||
        url.searchParams.get("uri");
      if (rawTarget) {
        try {
          const parsed = new URL(rawTarget);
          if (
            parsed.protocol === "showrunner:" || parsed.protocol === "aimvs:"
          ) {
            const station = parsed.host || parsed.pathname.replace(/^\//, "");
            const redirectUrl = new URL(options.studioOrigin);
            if (station) {
              redirectUrl.searchParams.set("station", station);
            }
            parsed.searchParams.forEach((val, key) => {
              redirectUrl.searchParams.set(key, val);
            });
            return Response.redirect(redirectUrl.toString(), 302);
          }
        } catch {
          // ignore parse error
        }
      }
      return Response.redirect(options.studioOrigin, 302);
    }

    // 2c. Static Assets direct service when workspaceRoot is available
    if (
      options.workspaceRoot &&
      (url.pathname.startsWith("/assets/") ||
        url.pathname === "/favicon.png" ||
        url.pathname === "/apple-touch-icon.png" ||
        url.pathname === "/favicon.svg")
    ) {
      try {
        const filePath = join(options.workspaceRoot, "static", url.pathname);
        const fileData = await Deno.readFile(filePath);
        const contentType = url.pathname.endsWith(".svg")
          ? "image/svg+xml"
          : url.pathname.endsWith(".png")
          ? "image/png"
          : "application/octet-stream";
        return new Response(fileData, {
          headers: {
            "content-type": contentType,
            "cache-control": "public, max-age=3600",
          },
        });
      } catch {
        // Fall through to proxy or error
      }
    }

    // 3. Reverse Proxy to Media Studio SvelteKit instance
    if (url.pathname.startsWith("//") || url.pathname.includes("\\")) {
      return new Response("Invalid request path", { status: 400 });
    }
    const originUrl = new URL(options.studioOrigin);
    const targetUrl = new URL(originUrl.origin);
    targetUrl.pathname = url.pathname;
    targetUrl.search = url.search;
    // A fetch response cannot relay upgraded sockets. Vite's disconnected
    // client otherwise repeatedly reloads the native window after its ping.
    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const protocol = req.headers.get("sec-websocket-protocol");
      if (
        !isLoopback(originUrl.hostname) ||
        (protocol !== "vite-hmr" && protocol !== "vite-ping")
      ) {
        return new Response("Unsupported desktop socket", { status: 403 });
      }
      targetUrl.protocol = originUrl.protocol === "https:" ? "wss:" : "ws:";
      const upstream = new WebSocket(targetUrl, protocol);
      const { socket, response } = Deno.upgradeWebSocket(req, { protocol });
      const pending: (string | ArrayBuffer)[] = [];
      const send = (destination: WebSocket, data: string | ArrayBuffer) => {
        if (destination.readyState === WebSocket.OPEN) destination.send(data);
      };
      const close = (destination: WebSocket) => {
        if (destination.readyState < WebSocket.CLOSING) destination.close();
      };
      socket.binaryType = upstream.binaryType = "arraybuffer";
      socket.onmessage = (event) => {
        if (upstream.readyState === WebSocket.CONNECTING) {
          pending.push(event.data);
        } else send(upstream, event.data);
      };
      upstream.onopen = () => {
        if (socket.readyState >= WebSocket.CLOSING) close(upstream);
        else for (const data of pending.splice(0)) send(upstream, data);
      };
      upstream.onmessage = (event) => send(socket, event.data);
      socket.onclose = socket.onerror = () => close(upstream);
      upstream.onclose = upstream.onerror = () => close(socket);
      return response;
    }
    try {
      const headers = new Headers(req.headers);
      headers.set("x-forwarded-host", url.host);
      headers.set("x-forwarded-proto", url.protocol.replace(":", ""));

      const proxyReq = new Request(targetUrl.toString(), {
        method: req.method,
        headers,
        body: (req.method === "GET" || req.method === "HEAD")
          ? undefined
          : req.body,
        redirect: "manual",
      });

      const proxyRes = await fetch(proxyReq);
      const resHeaders = new Headers(proxyRes.headers);
      resHeaders.set(
        "content-security-policy",
        "default-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:; frame-ancestors 'self' vscode-webview: http://127.0.0.1:* http://localhost:*; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* wss://kraken-dev.helixpods.ai",
      );
      resHeaders.set("x-frame-options", "SAMEORIGIN");
      return new Response(proxyRes.body, {
        status: proxyRes.status,
        statusText: proxyRes.statusText,
        headers: resHeaders,
      });
    } catch {
      // Fallback: If API call, return structured JSON
      if (url.pathname.startsWith("/api/")) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: "studio_backend_offline",
            targetOrigin: options.studioOrigin,
            message: "Media Studio backend is offline or starting up.",
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }

      // Branded Launchpad HTML with automatic reconnection polling
      return new Response(
        `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Showrunner Media Studio · Connecting...</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { background: #121018; border: 1px solid #27272a; border-radius: 16px; padding: 40px; max-width: 520px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.7); }
    .logo { width: 72px; height: 72px; margin: 0 auto 20px; border-radius: 16px; background: linear-gradient(135deg, #ff582d, #8b5cf6); padding: 4px; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 20px rgba(255,88,45,0.3); }
    .logo img { width: 56px; height: 56px; object-fit: contain; }
    h1 { font-size: 1.25rem; font-weight: 700; margin: 0 0 6px; color: #ffffff; letter-spacing: 0.05em; }
    .sub { font-size: 0.75rem; font-weight: 600; color: #ff582d; letter-spacing: 0.1em; text-transform: uppercase; margin-bottom: 24px; }
    p { font-size: 0.88rem; color: #a1a1aa; line-height: 1.6; margin: 8px 0; }
    code { background: #18181b; border: 1px solid #27272a; padding: 3px 8px; border-radius: 6px; color: #38bdf8; font-family: ui-monospace, monospace; font-size: 0.85rem; }
    .status { margin-top: 24px; padding: 12px; border-radius: 8px; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.3); display: flex; align-items: center; justify-content: center; gap: 10px; font-size: 0.82rem; color: #fbbf24; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #fbbf24; animation: pulse 1.4s infinite; }
    @keyframes pulse { 0% { opacity: 0.4; transform: scale(0.9); } 50% { opacity: 1; transform: scale(1.1); } 100% { opacity: 0.4; transform: scale(0.9); } }
    .actions { margin-top: 24px; display: flex; gap: 12px; justify-content: center; }
    .btn { display: inline-flex; align-items: center; gap: 6px; background: #8b5cf6; color: white; padding: 9px 18px; border-radius: 8px; text-decoration: none; font-size: 0.85rem; font-weight: 600; transition: background 0.15s; }
    .btn:hover { background: #7c3aed; }
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">
      <img src="/assets/channel-logo.png" alt="Showrunner" onerror="this.style.display='none'" />
    </div>
    <h1>SHOWRUNNER MEDIA STUDIO</h1>
    <div class="sub">The AI Music Video Show · Desktop Workstation</div>
    <p>Desktop container is active. Connecting to the broadcast runtime at <code>${options.studioOrigin}</code>...</p>
    <p>To start the local workstation, run:<br><code>pnpm run sidecar:start</code> or <code>pnpm run dev</code></p>
    <div class="status">
      <span class="dot"></span>
      <span id="status-text">Attempting auto-reconnection...</span>
    </div>
    <div class="actions">
      <a href="javascript:location.reload()" class="btn">↻ Refresh Now</a>
    </div>
  </div>
  <script>
    async function checkBackend() {
      try {
        const res = await fetch('/health', { cache: 'no-cache' });
        if (res.ok) {
          const data = await res.json();
          const probe = await fetch('/', { method: 'HEAD', cache: 'no-cache' });
          if (probe.status < 500) {
            const st = document.getElementById('status-text');
            if (st) st.textContent = 'Connected! Reloading...';
            location.reload();
            return;
          }
        }
      } catch {}
      setTimeout(checkBackend, 1200);
    }
    setTimeout(checkBackend, 1000);
  </script>
</body>
</html>`,
        {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        },
      );
    }
  };
}
