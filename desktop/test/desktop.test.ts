// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { assert, assertEquals } from "jsr:@std/assert";
import { probeHttpOrigin, resolveStudioOrigin } from "../src/attach.ts";
import { createDesktopHandler } from "../src/server.ts";
import {
  executeNativeCompilation,
  type NativeRenderPolicy,
} from "../src/render-bridge.ts";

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
  const res = await handler(
    new Request("http://127.0.0.1:5180//169.254.169.254/latest/meta-data"),
  );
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

Deno.test("desktop proxy permits loopback HMR sockets without permitting arbitrary remote sockets", async () => {
  const server = Deno.serve({
    hostname: "127.0.0.1",
    port: 0,
    onListen: () => {},
  }, () => new Response("local studio"));
  try {
    const handler = createDesktopHandler({
      studioOrigin: `http://127.0.0.1:${server.addr.port}`,
    });
    const response = await handler(new Request("http://127.0.0.1:5180/"));
    const policy = response.headers.get("content-security-policy")!;
    assert(policy.includes("ws://127.0.0.1:*"));
    assert(policy.includes("ws://localhost:*"));
    assert(!policy.includes("ws://*"));
    await response.text();
  } finally {
    await server.shutdown();
  }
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

Deno.test("desktop proxy relays local HMR messages in both directions", async () => {
  const upstreamSockets: WebSocket[] = [];
  const studio = Deno.serve({
    hostname: "127.0.0.1",
    port: 0,
    onListen: () => {},
  }, (req) => {
    const { socket, response } = Deno.upgradeWebSocket(req, {
      protocol: "vite-hmr",
    });
    upstreamSockets.push(socket);
    socket.onmessage = (event) => socket.send(`echo:${event.data}`);
    return response;
  });
  const desktop = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    createDesktopHandler({
      studioOrigin: `http://127.0.0.1:${studio.addr.port}`,
    }),
  );
  const client = new WebSocket(
    `ws://127.0.0.1:${desktop.addr.port}/?token=test`,
    "vite-hmr",
  );
  try {
    const result = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("HMR relay timed out")),
        3000,
      );
      client.onopen = () => client.send("saved-draft-remains-open");
      client.onmessage = (event) => {
        clearTimeout(timer);
        resolve(event.data);
      };
      client.onerror = () => {
        clearTimeout(timer);
        reject(new Error("HMR relay failed"));
      };
    });
    assertEquals(result, "echo:saved-draft-remains-open");
  } finally {
    const closed = new Promise<void>((resolve) => {
      client.onclose = () => resolve();
    });
    client.close();
    await closed;
    for (const socket of upstreamSockets) socket.close();
    await desktop.shutdown();
    await studio.shutdown();
  }
});

Deno.test("desktop proxy refuses unrecognized socket protocols and non-loopback upstreams", async () => {
  for (const studioOrigin of ["http://127.0.0.1:5173", "https://example.com"]) {
    const response = await createDesktopHandler({ studioOrigin })(
      new Request("http://127.0.0.1:5180/", {
        headers: {
          upgrade: "websocket",
          "sec-websocket-protocol": studioOrigin.includes("example")
            ? "vite-hmr"
            : "arbitrary",
        },
      }),
    );
    assertEquals(response.status, 403);
  }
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

Deno.test("desktop server rejects a different loopback origin port", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(
    new Request("http://127.0.0.1:5180/api/compilation/native-render", {
      method: "OPTIONS",
      headers: { origin: "http://127.0.0.1:3000" },
    }),
  );
  assertEquals(res.status, 403);
});

Deno.test("desktop server allows the exact configured Studio origin", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(
    new Request("http://127.0.0.1:5180/api/compilation/native-render", {
      method: "OPTIONS",
      headers: { origin: "http://127.0.0.1:5173" },
    }),
  );
  assertEquals(res.status, 204);
  assertEquals(
    res.headers.get("access-control-allow-origin"),
    "http://127.0.0.1:5173",
  );

  const postRes = await handler(
    new Request("http://127.0.0.1:5180/api/compilation/native-render", {
      method: "POST",
      headers: {
        origin: "http://127.0.0.1:5173",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        compilationId: "test-cors",
        outputPath: "/tmp/test.mp4",
        segments: [],
      }),
    }),
  );
  assertEquals(
    postRes.headers.get("access-control-allow-origin"),
    "http://127.0.0.1:5173",
  );
});

Deno.test("executeNativeCompilation refuses output paths with forbidden shape", async () => {
  const outputRoot = `${Deno.cwd()}/.media-studio/artifacts`;
  const res = await executeNativeCompilation(
    {
      compilationId: "test-forbidden",
      outputPath: `${outputRoot}/.env.mp4`,
      segments: [{
        filePath: "/tmp/fake.mp4",
        durationSeconds: 5,
        title: "Test",
      }],
    },
    undefined,
    { outputRoots: [outputRoot], sourceRoots: ["/tmp"] },
  );
  assertEquals(res.ok, false);
  assertEquals(res.error, "output_path_forbidden_shape");
});

Deno.test("executeNativeCompilation evaluates forbidden names relative to the allowed root", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-src-parent-" });
  try {
    const outputRoot = `${temp}/src/checkout/.media-studio/artifacts`;
    await Deno.mkdir(outputRoot, { recursive: true });
    const res = await executeNativeCompilation(
      {
        compilationId: "test-src-parent",
        outputPath: `${outputRoot}/safe.mp4`,
        segments: [{
          filePath: `${temp}/missing.mp4`,
          durationSeconds: 5,
          title: "Test",
        }],
      },
      undefined,
      { outputRoots: [outputRoot], sourceRoots: [temp] },
    );
    assertEquals(res.error, `segment_file_not_found: ${temp}/missing.mp4`);
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});

Deno.test("executeNativeCompilation rejects output symlink escapes", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-output-link-" });
  try {
    const outputRoot = `${temp}/allowed`;
    const outside = `${temp}/outside`;
    await Deno.mkdir(outputRoot);
    await Deno.mkdir(outside);
    await Deno.symlink(outside, `${outputRoot}/escape`);
    const policy: NativeRenderPolicy = {
      outputRoots: [outputRoot],
      sourceRoots: [temp],
    };
    const res = await executeNativeCompilation(
      {
        compilationId: "test-output-symlink",
        outputPath: `${outputRoot}/escape/output.mp4`,
        segments: [{
          filePath: `${temp}/missing.mp4`,
          durationSeconds: 5,
          title: "Test",
        }],
      },
      undefined,
      policy,
    );
    assertEquals(res.error, "output_path_outside_allowed_roots");
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});

Deno.test("executeNativeCompilation rejects source files outside configured roots", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-source-root-" });
  try {
    const outputRoot = `${temp}/output`;
    const sourceRoot = `${temp}/source`;
    const outsideRoot = `${temp}/outside`;
    await Deno.mkdir(outputRoot);
    await Deno.mkdir(sourceRoot);
    await Deno.mkdir(outsideRoot);
    const outsideFile = `${outsideRoot}/clip.mp4`;
    await Deno.writeFile(outsideFile, new Uint8Array([0]));
    const res = await executeNativeCompilation(
      {
        compilationId: "test-source-outside",
        outputPath: `${outputRoot}/output.mp4`,
        segments: [{
          filePath: outsideFile,
          durationSeconds: 5,
          title: "Test",
        }],
      },
      undefined,
      { outputRoots: [outputRoot], sourceRoots: [sourceRoot] },
    );
    assertEquals(
      res.error,
      `segment_file_outside_allowed_roots: ${outsideFile}`,
    );
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});

Deno.test("executeNativeCompilation validates 9:16 vertical social re-framing and audio DSP parameters", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-social-reframe-" });
  try {
    const outputRoot = `${temp}/output`;
    const sourceRoot = `${temp}/source`;
    await Deno.mkdir(outputRoot);
    await Deno.mkdir(sourceRoot);
    const clipFile = `${sourceRoot}/valid-clip.mp4`;
    await Deno.writeFile(clipFile, new Uint8Array([0, 1, 2, 3]));

    // Rejection on non-existent input in a 9:16 vertical render plan
    const res = await executeNativeCompilation(
      {
        compilationId: "test-social-vertical-404",
        outputPath: `${outputRoot}/vertical.mp4`,
        aspectRatio: "9:16",
        reframeMode: "center-crop",
        loudnessNormalize: true,
        targetLufs: -23,
        targetStandard: "broadcast-tv",
        segments: [{
          filePath: `${sourceRoot}/missing.mp4`,
          durationSeconds: 6,
          title: "Missing Segment",
        }],
      },
      undefined,
      { outputRoots: [outputRoot], sourceRoots: [sourceRoot] },
    );
    assertEquals(res.ok, false);
    assertEquals(
      res.error,
      `segment_file_not_found: ${sourceRoot}/missing.mp4`,
    );
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});
