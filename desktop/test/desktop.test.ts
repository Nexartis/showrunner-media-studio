// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { assertEquals, assert } from "jsr:@std/assert";
import { probeHttpOrigin, resolveStudioOrigin } from "../src/attach.ts";
import { createDesktopHandler } from "../src/server.ts";
import { executeNativeCompilation } from "../src/render-bridge.ts";

Deno.test("desktop server /health endpoint returns status and hardware acceleration info", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(new Request("http://127.0.0.1:5180/health"));
  assertEquals(res.status, 200);
  const data = await res.json();
  assertEquals(data.ok, true);
  assertEquals(data.service, "showrunner-media-studio-desktop");
  assert(typeof data.platform === "string");
  if (Deno.build.os === "darwin") {
    assertEquals(data.videotoolbox_accelerated, true);
  }
});

Deno.test("resolveStudioOrigin returns candidate origin when server is offline", async () => {
  const res = await resolveStudioOrigin();
  assert(res.origin.startsWith("http"));
});

Deno.test("probeHttpOrigin returns false for unreachable port", async () => {
  const isUp = await probeHttpOrigin("http://127.0.0.1:59999", 100);
  assertEquals(isUp, false);
});

Deno.test("desktop server rejects protocol-relative SSRF paths", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(new Request("http://127.0.0.1:5180//169.254.169.254/latest/meta-data"));
  assertEquals(res.status, 400);
});

Deno.test("executeNativeCompilation refuses empty segments with classified error", async () => {
  const res = await executeNativeCompilation({
    compilationId: "test-empty",
    outputPath: "/tmp/test.mp4",
    segments: [],
  });
  assertEquals(res.ok, false);
  assertEquals(res.error, "no_segments_provided");
});

Deno.test("desktop server serves branded launchpad HTML when backend is offline", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:59998",
  });
  const res = await handler(new Request("http://127.0.0.1:5180/"));
  assertEquals(res.status, 200);
  const text = await res.text();
  assert(text.includes("SHOWRUNNER MEDIA STUDIO"));
  assert(text.includes("Attempting auto-reconnection"));
});

Deno.test("desktop server returns 503 JSON for /api requests when backend is offline", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:59998",
  });
  const res = await handler(new Request("http://127.0.0.1:5180/api/projects"));
  assertEquals(res.status, 503);
  const data = await res.json();
  assertEquals(data.ok, false);
  assertEquals(data.error, "studio_backend_offline");
});

Deno.test("desktop server handles showrunner:// and aimvs:// protocol deep links", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(
    new Request("http://127.0.0.1:5180/open?url=showrunner://compilation"),
  );
  assertEquals(res.status, 302);
  const loc = res.headers.get("location");
  assert(loc !== null);
  assert(loc?.includes("station=compilation"));
});

Deno.test("desktop server serves static assets directly from workspaceRoot", async () => {
  const workspaceRoot = Deno.cwd().endsWith("/desktop")
    ? Deno.cwd().replace(/\/desktop$/, "")
    : Deno.cwd();
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:59998",
    workspaceRoot,
  });
  const res = await handler(new Request("http://127.0.0.1:5180/favicon.png"));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("content-type"), "image/png");
});

Deno.test("desktop server rejects external host header for DNS rebinding protection", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(
    new Request("http://127.0.0.1:5180/health", {
      headers: { host: "attacker.com" },
    }),
  );
  assertEquals(res.status, 403);
});

Deno.test("desktop server rejects foreign untrusted origin header", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(
    new Request("http://127.0.0.1:5180/health", {
      headers: { origin: "https://evil.example.com" },
    }),
  );
  assertEquals(res.status, 403);
});

Deno.test("executeNativeCompilation refuses output paths with forbidden shape", async () => {
  const res = await executeNativeCompilation({
    compilationId: "test-forbidden",
    outputPath: `${Deno.cwd()}/src/malicious.mp4`,
    segments: [{ filePath: "/tmp/fake.mp4", durationSeconds: 5, title: "Test" }],
  });
  assertEquals(res.ok, false);
  assertEquals(res.error, "output_path_forbidden_shape");
});
