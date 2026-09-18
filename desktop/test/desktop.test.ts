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
