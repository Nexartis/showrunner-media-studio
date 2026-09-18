// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { executeNativeCompilation, type NativeRenderRequest } from "./render-bridge.ts";

export interface ServerOptions {
  studioOrigin: string;
  workspaceRoot?: string;
  fontFile?: string;
}

export function createDesktopHandler(options: ServerOptions): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);

    // 1. Health Probe
    if (url.pathname === "/health") {
      return new Response(
        JSON.stringify({
          ok: true,
          service: "showrunner-media-studio-desktop",
          platform: Deno.build.os,
          arch: Deno.build.arch,
          videotoolbox_accelerated: Deno.build.os === "darwin",
          targetOrigin: options.studioOrigin,
        }),
        { headers: { "content-type": "application/json" } },
      );
    }

    // 2. Hardware Compilation Execution Bridge
    if (url.pathname === "/api/compilation/native-render" && req.method === "POST") {
      try {
        const body = (await req.json()) as NativeRenderRequest;
        const result = await executeNativeCompilation(body, options.fontFile);
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { "content-type": "application/json" },
        });
      } catch (err) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
          { status: 500, headers: { "content-type": "application/json" } },
        );
      }
    }

    // 2b. Protocol Deep-Link Handler (showrunner:// and aimvs://)
    if (url.pathname === "/open" || url.pathname === "/protocol") {
      const rawTarget = url.searchParams.get("url") || url.searchParams.get("uri");
      if (rawTarget) {
        try {
          const parsed = new URL(rawTarget);
          if (parsed.protocol === "showrunner:" || parsed.protocol === "aimvs:") {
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

    // 3. Reverse Proxy to Media Studio SvelteKit instance
    if (url.pathname.startsWith("//") || url.pathname.includes("\\")) {
      return new Response("Invalid request path", { status: 400 });
    }
    const originUrl = new URL(options.studioOrigin);
    const targetUrl = new URL(originUrl.origin);
    targetUrl.pathname = url.pathname;
    targetUrl.search = url.search;
    try {
      const headers = new Headers(req.headers);
      headers.set("x-forwarded-host", url.host);
      headers.set("x-forwarded-proto", url.protocol.replace(":", ""));

      const proxyReq = new Request(targetUrl.toString(), {
        method: req.method,
        headers,
        body: (req.method === "GET" || req.method === "HEAD") ? undefined : req.body,
        redirect: "manual",
      });

      const proxyRes = await fetch(proxyReq);
      const resHeaders = new Headers(proxyRes.headers);
      resHeaders.set(
        "content-security-policy",
        "default-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:; frame-ancestors 'self' vscode-webview: http://127.0.0.1:* http://localhost:*; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' http://127.0.0.1:* http://localhost:* wss://kraken-dev.helixpods.ai"
      );
      resHeaders.set("x-frame-options", "SAMEORIGIN");
      return new Response(proxyRes.body, {
        status: proxyRes.status,
        statusText: proxyRes.statusText,
        headers: resHeaders,
      });
    } catch {
      // Fallback: If Studio backend isn't running yet, render clean launchpad
      return new Response(
        `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Showrunner Media Studio · Desktop Launchpad</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .card { background: #18181b; border: 1px solid #27272a; border-radius: 12px; padding: 32px; max-width: 500px; text-align: center; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
    h1 { font-size: 1.3rem; margin-top: 0; color: #ffffff; }
    p { font-size: 0.9rem; color: #a1a1aa; line-height: 1.5; }
    code { background: #27272a; padding: 2px 6px; border-radius: 4px; color: #38bdf8; font-family: monospace; }
    .status { margin-top: 20px; display: inline-flex; align-items: center; gap: 8px; font-size: 0.8rem; color: #f59e0b; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; }
    .btn { display: inline-block; margin-top: 20px; background: #8b5cf6; color: white; padding: 8px 16px; border-radius: 6px; text-decoration: none; font-size: 0.85rem; font-weight: 600; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Showrunner Media Studio Workstation</h1>
    <p>The desktop container is active, but the frontend server at <code>${options.studioOrigin}</code> is starting up.</p>
    <p>Run <code>pnpm run dev</code> inside <code>musicvideoshow-media-studio</code> to start the Svelte 5 studio workstation.</p>
    <div class="status"><span class="dot"></span> Waiting for studio origin...</div>
    <div><a href="javascript:location.reload()" class="btn">↻ Refresh Window</a></div>
  </div>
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
