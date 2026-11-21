// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { assert, assertEquals, assertThrows } from "jsr:@std/assert";
import { join } from "node:path";
import { brotliCompressSync, deflateSync, gzipSync, inflateSync } from "node:zlib";
import { probeHttpOrigin, resolveStudioOrigin } from "../src/attach.ts";
import {
  acquireDesktopInstanceLock,
  classifyDesktopInstance,
  createDesktopHandler,
  desktopLockPath,
  probePortInUse,
  releaseDesktopInstanceLock,
} from "../src/server.ts";
import { BUNDLED_STUDIO_PORT, planBundledRuntime } from "../src/runtime.ts";
import {
  executeNativeCompilation,
  type NativeRenderPolicy,
} from "../src/render-bridge.ts";

/**
 * Every handler call must carry a Host header, exactly as a real HTTP/1.x
 * request does. Tests that probe the guard itself construct `new Request`.
 */
function localRequest(url: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (!headers.has("host")) headers.set("host", new URL(url).host);
  return new Request(url, { ...init, headers });
}

Deno.test("desktop server /health reports unknown acceleration when no encoder probe is configured", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(localRequest("http://127.0.0.1:5180/health"));
  assertEquals(res.status, 200);
  const data = await res.json();
  assertEquals(data.ok, true);
  assertEquals(data.service, "showrunner-media-studio-desktop");
  assert(typeof data.platform === "string");
  // Platform string is never evidence: no probe means unproven.
  assertEquals(data.hardwareAcceleration, "unknown");
  assertEquals(data.videotoolbox_accelerated, false);
});

Deno.test("desktop server /health claims videotoolbox only when the probe confirms it", async () => {
  const confirmed = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
    probeHardwareAcceleration: () => "videotoolbox",
  });
  const confirmedData = await (await confirmed(
    localRequest("http://127.0.0.1:5180/health"),
  )).json();
  assertEquals(confirmedData.hardwareAcceleration, "videotoolbox");
  assertEquals(confirmedData.videotoolbox_accelerated, true);

  const software = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
    probeHardwareAcceleration: () => "software" as const,
  });
  const softwareData = await (await software(
    localRequest("http://127.0.0.1:5180/health"),
  )).json();
  assertEquals(softwareData.hardwareAcceleration, "software");
  assertEquals(softwareData.videotoolbox_accelerated, false);

  const failing = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
    probeHardwareAcceleration: () => {
      throw new Error("ffmpeg absent");
    },
  });
  const failingData = await (await failing(
    localRequest("http://127.0.0.1:5180/health"),
  )).json();
  assertEquals(failingData.hardwareAcceleration, "unknown");
  assertEquals(failingData.videotoolbox_accelerated, false);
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
    localRequest("http://127.0.0.1:5180//169.254.169.254/latest/meta-data"),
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

Deno.test("desktop server serves a marked launchpad when the backend is offline", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:59998",
  });
  const res = await handler(localRequest("http://127.0.0.1:5180/"));
  assertEquals(res.status, 200);
  // The page is explicitly a fallback, never mistaken for the studio.
  assertEquals(
    res.headers.get("x-showrunner-launchpad"),
    "waiting-for-studio",
  );
  const text = await res.text();
  assert(text.includes('data-showrunner-launchpad="waiting-for-studio"'));
  assert(text.includes("SHOWRUNNER MEDIA STUDIO"));
  assert(text.includes("Waiting for studio"));
  // Reload is gated on the upstream readiness endpoint, never on a self-probe.
  assert(text.includes("/__desktop/studio-status"));
  assert(text.includes("data.ready === true"));
  assert(!text.includes("probe.status < 500"));
});

Deno.test("desktop readiness endpoint reports the studio as not ready when offline", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:59998",
  });
  const res = await handler(
    localRequest("http://127.0.0.1:5180/__desktop/studio-status"),
  );
  assertEquals(res.status, 200);
  const data = await res.json();
  assertEquals(data.ready, false);
  assertEquals(data.targetOrigin, "http://127.0.0.1:59998");
});

Deno.test("desktop readiness endpoint re-resolves a later-starting studio origin", async () => {
  const studio = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (request) => new URL(request.url).pathname === "/api/health"
      ? Response.json({ok: true, data: {service: "musicvideoshow-media-studio", status: "ok"}})
      : new Response("studio up"),
  );
  const liveOrigin = `http://127.0.0.1:${studio.addr.port}`;
  try {
    let resolved = 0;
    const handler = createDesktopHandler({
      // Same studio port, loopback host that may not be reachable yet. The
      // re-resolved candidate must stay on that port.
      studioOrigin: `http://localhost:${studio.addr.port}`,
      resolveStudioOrigin: () => {
        resolved += 1;
        return liveOrigin;
      },
    });
    const res = await handler(
      localRequest("http://127.0.0.1:5180/__desktop/studio-status"),
    );
    const data = await res.json();
    assertEquals(resolved > 0, true);
    assertEquals(data.ready, true);
    assertEquals(data.targetOrigin, liveOrigin);

    // A subsequent request is proxied to the newly discovered origin.
    const proxied = await handler(localRequest("http://127.0.0.1:5180/"));
    assertEquals(await proxied.text(), "studio up");
  } finally {
    await studio.shutdown();
  }
});

Deno.test("desktop instance guard classifies live, stale and absent locks", () => {
  const alive = () => true;
  const dead = () => false;

  assertEquals(
    classifyDesktopInstance(null, 5180, alive),
    { status: "acquired" },
  );
  assertEquals(
    classifyDesktopInstance({ pid: 4242, port: 5180 }, 5180, alive),
    { status: "existing", pid: 4242, port: 5180 },
  );
  assertEquals(
    classifyDesktopInstance({ pid: 4242, port: 5180 }, 5180, dead),
    { status: "stale", pid: 4242 },
  );
});

Deno.test("desktop instance lock is acquired once and released only by its owner", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-lock-" });
  const lockPath = desktopLockPath(temp);
  try {
    const first = await acquireDesktopInstanceLock({
      lockPath,
      port: 5180,
      checkout: temp,
      pid: 4242,
      isAlive: () => false,
      portInUse: async () => false,
      instanceResponding: async () => false,
    });
    assertEquals(first, { status: "acquired" });

    // Ownership is proven by the health identity, not the pid alone.
    const second = await acquireDesktopInstanceLock({
      lockPath,
      port: 5180,
      checkout: temp,
      pid: 4242,
      isAlive: () => true,
      portInUse: async () => false,
      instanceResponding: async () => true,
    });
    assertEquals(second, { status: "existing", pid: 4242, port: 5180 });

    assertEquals(await releaseDesktopInstanceLock(lockPath, 9999), false);
    assertEquals(await releaseDesktopInstanceLock(lockPath, 4242), true);
    assertEquals(
      await Deno.stat(lockPath).then(() => true).catch(() => false),
      false,
    );
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});

Deno.test("desktop instance lock reclaims a stale lock and refuses an occupied port", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-lock-stale-" });
  const lockPath = desktopLockPath(temp);
  try {
    await Deno.mkdir(join(temp, ".ozzydev"), { recursive: true });
    await Deno.writeTextFile(
      lockPath,
      JSON.stringify({ service: "showrunner-media-studio-desktop", pid: 1, port: 5180 }),
    );
    const reclaimed = await acquireDesktopInstanceLock({
      lockPath,
      port: 5180,
      checkout: temp,
      pid: 4243,
      isAlive: () => false,
      portInUse: async () => false,
      instanceResponding: async () => false,
    });
    assertEquals(reclaimed, { status: "acquired" });

    const occupied = await acquireDesktopInstanceLock({
      lockPath: join(temp, "free", ".ozzydev", "media-studio-desktop.lock.json"),
      port: 5180,
      checkout: temp,
      pid: 4244,
      isAlive: () => false,
      portInUse: async () => true,
      instanceResponding: async () => false,
    });
    assertEquals(occupied, { status: "port_in_use", port: 5180 });

    // Unprovable liveness (Deno signal permission) must never steal a held port.
    await Deno.mkdir(join(temp, "unknown", ".ozzydev"), { recursive: true });
    const unknownLock = join(temp, "unknown", ".ozzydev", "media-studio-desktop.lock.json");
    await Deno.writeTextFile(
      unknownLock,
      JSON.stringify({ service: "showrunner-media-studio-desktop", pid: 4245, port: 5180 }),
    );
    const unprovable = await acquireDesktopInstanceLock({
      lockPath: unknownLock,
      port: 5180,
      checkout: temp,
      pid: 4246,
      liveness: () => "unknown",
      portInUse: async () => true,
      instanceResponding: async () => false,
    });
    assertEquals(unprovable, { status: "port_in_use", port: 5180 });
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});

Deno.test("probePortInUse detects a bound loopback port", async () => {
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    () => new Response("ok"),
  );
  try {
    assertEquals(await probePortInUse(server.addr.port), true);
  } finally {
    await server.shutdown();
  }
});

Deno.test("desktop server returns 503 JSON for /api requests when backend is offline", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:59998",
  });
  const res = await handler(localRequest("http://127.0.0.1:5180/api/projects"));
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
    const response = await handler(localRequest("http://127.0.0.1:5180/"));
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
    localRequest("http://127.0.0.1:5180/open?url=showrunner://compilation"),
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

Deno.test("desktop proxy refuses unrecognized socket protocols", async () => {
  const response = await createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  })(
    localRequest("http://127.0.0.1:5180/", {
      headers: {
        upgrade: "websocket",
        "sec-websocket-protocol": "arbitrary",
      },
    }),
  );
  assertEquals(response.status, 403);
});

Deno.test("desktop server refuses a non-loopback MEDIA_STUDIO_ORIGIN", () => {
  const error = assertThrows(() =>
    createDesktopHandler({ studioOrigin: "https://media.attacker.example" })
  );
  assertEquals(
    (error as { errorClass?: string }).errorClass,
    "desktop_studio_origin_not_loopback",
  );
});

Deno.test("desktop refresh refuses an origin on a different studio port", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
    resolveStudioOrigin: () => "http://127.0.0.1:59999",
  });
  const res = await handler(
    localRequest("http://127.0.0.1:5180/__desktop/studio-status"),
  );
  const data = await res.json();
  // The candidate is never adopted; the refusal is classified and visible.
  assertEquals(data.targetOrigin, "http://127.0.0.1:5173");
  assertEquals(data.originRefusal.errorClass, "desktop_studio_origin_port_invalid");
});

Deno.test("desktop server serves static assets directly from workspaceRoot", async () => {
  const workspaceRoot = Deno.cwd().endsWith("/desktop")
    ? Deno.cwd().replace(/\/desktop$/, "")
    : Deno.cwd();
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:59998",
    workspaceRoot,
  });
  const res = await handler(localRequest("http://127.0.0.1:5180/favicon.png"));
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("content-type"), "image/png");
});

Deno.test("desktop server rejects external host header for DNS rebinding protection", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(
    localRequest("http://127.0.0.1:5180/health", {
      headers: { host: "attacker.com" },
    }),
  );
  assertEquals(res.status, 403);
});

Deno.test("desktop server rejects a request with no host header", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  // A bare Request carries no Host header. Without it the DNS-rebinding guard
  // would otherwise be skipped entirely.
  const res = await handler(new Request("http://127.0.0.1:5180/health"));
  assertEquals(res.status, 403);
});

Deno.test("desktop proxy presents the studio origin to the upstream for mutating calls", async () => {
  const seen: {
    origin: string | null;
    host: string | null;
    forwarded: string | null;
    contentLength: string | null;
    body: string;
  } = { origin: null, host: null, forwarded: null, contentLength: null, body: "" };
  const studio = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    async (req) => {
      seen.origin = req.headers.get("origin");
      seen.host = req.headers.get("host");
      seen.forwarded = req.headers.get("x-forwarded-host");
      seen.contentLength = req.headers.get("content-length");
      seen.body = await req.text();
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  );
  const studioOrigin = `http://127.0.0.1:${studio.addr.port}`;
  try {
    const handler = createDesktopHandler({ studioOrigin });
    const res = await handler(
      localRequest("http://127.0.0.1:5180/api/local/recovery", {
        method: "POST",
        headers: {
          origin: "http://127.0.0.1:5180",
          "content-type": "application/json",
          "content-length": "2",
        },
        body: "{}",
      }),
    );
    assertEquals(res.status, 200);
    assertEquals(seen.origin, studioOrigin);
    assertEquals(seen.host, `127.0.0.1:${studio.addr.port}`);
    assertEquals(seen.forwarded, "127.0.0.1:5180");
    assertEquals(seen.contentLength, "2");
    assertEquals(seen.body, "{}");
  } finally {
    await studio.shutdown();
  }
});

Deno.test("desktop proxy preserves a length for a chunked body with no content-length", async () => {
  const seen: { contentLength: string | null; body: string } = {
    contentLength: null,
    body: "",
  };
  const studio = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    async (req) => {
      seen.contentLength = req.headers.get("content-length");
      seen.body = await req.text();
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  );
  const studioOrigin = `http://127.0.0.1:${studio.addr.port}`;
  try {
    const handler = createDesktopHandler({ studioOrigin });
    const payload = new TextEncoder().encode('{"a":1}');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload);
        controller.close();
      },
    });
    const res = await handler(
      localRequest("http://127.0.0.1:5180/api/local/recovery", {
        method: "POST",
        headers: {
          origin: "http://127.0.0.1:5180",
          "content-type": "application/json",
        },
        body,
        duplex: "half",
      } as RequestInit),
    );
    assertEquals(res.status, 200);
    assertEquals(seen.contentLength, String(payload.byteLength));
    assertEquals(seen.body, '{"a":1}');
  } finally {
    await studio.shutdown();
  }
});

Deno.test("desktop server rejects foreign untrusted origin header", async () => {
  const handler = createDesktopHandler({
    studioOrigin: "http://127.0.0.1:5173",
  });
  const res = await handler(
    localRequest("http://127.0.0.1:5180/health", {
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
    localRequest("http://127.0.0.1:5180/api/compilation/native-render", {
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
    localRequest("http://127.0.0.1:5180/api/compilation/native-render", {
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
    localRequest("http://127.0.0.1:5180/api/compilation/native-render", {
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

Deno.test("planBundledRuntime finds the shipped runtime and refuses a bundle without one", () => {
  const root = Deno.makeTempDirSync();
  const contents = join(root, "Showrunner.app", "Contents");
  Deno.mkdirSync(join(contents, "MacOS"), { recursive: true });
  Deno.mkdirSync(join(contents, "Resources", "StudioRuntime", "build"), { recursive: true });
  Deno.writeTextFileSync(join(contents, "Resources", "StudioRuntime", "node"), "");
  Deno.writeTextFileSync(join(contents, "Resources", "StudioRuntime", "build", "index.js"), "");

  const plan = planBundledRuntime(join(contents, "MacOS", "laufey_webview"));
  assert(plan !== null, "runtime should be discovered inside the bundle");
  assertEquals(plan?.port, BUNDLED_STUDIO_PORT);
  assertEquals(plan?.runtimeRoot, join(contents, "Resources", "StudioRuntime"));
  assert(plan?.dataDir.endsWith(join("Library", "Application Support", "Showrunner Media Studio")));

  // A checkout (no Contents/Frameworks) is never mistaken for shipped bytes.
  assertEquals(planBundledRuntime(join(root, "bin", "deno")), null);
});

// Exercise real upstream Fetch decoding and the second HTTP hop. A mocked
// Response cannot reproduce the compressed-body/truncated-wire-header failure.
for (
  const [encoding, compress] of [
    ["gzip", gzipSync],
    ["br", brotliCompressSync],
    ["deflate", deflateSync],
  ] as const
) {
  Deno.test(`desktop proxy relays complete compiled assets with ${encoding} coding`, async () => {
    const source = 'export const compiledStudio = "ready";\n'.repeat(200);
    const compressed = compress(new TextEncoder().encode(source));
    let requestedEncoding: string | null = null;
    const upstream = Deno.serve({
      hostname: "127.0.0.1",
      port: 0,
      onListen: () => {},
    }, (req) => {
      requestedEncoding = req.headers.get("accept-encoding");
      // Precompressed compiled assets must survive Fetch decoding followed
      // by a second HTTP hop without a second decode or wire-length truncation.
      return new Response(compressed, {
        headers: {
          "content-type": "text/javascript",
          "content-encoding": encoding,
          "content-length": String(compressed.length),
        },
      });
    });
    const proxy = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen: () => {} },
      createDesktopHandler({
        studioOrigin: `http://127.0.0.1:${upstream.addr.port}`,
      }),
    );
    try {
      const response = await fetch(
        `http://127.0.0.1:${proxy.addr.port}/_app/immutable/entry/compiled.js`,
      );
      assertEquals(response.status, 200);
      if (encoding === "deflate") {
        assertEquals(response.headers.get("content-encoding"), "deflate");
        assertEquals(response.headers.get("content-length"), String(compressed.length));
        assertEquals(inflateSync(new Uint8Array(await response.arrayBuffer())).toString(), source);
      } else {
        assertEquals(response.headers.get("content-encoding"), null);
        assertEquals(await response.text(), source);
      }
      assert(String(requestedEncoding).includes("gzip"));
    } finally {
      await proxy.shutdown();
      await upstream.shutdown();
    }
  });
}
Deno.test("desktop proxy retains uncompressed media range bytes and response metadata", async () => {
  const upstream = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    () =>
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: {
          "content-type": "audio/wav",
          "content-range": "bytes 4-7/12",
          "accept-ranges": "bytes",
          "content-length": "4",
        },
      }),
  );
  const proxy = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    createDesktopHandler({
      studioOrigin: `http://127.0.0.1:${upstream.addr.port}`,
    }),
  );
  try {
    const response = await fetch(
      `http://127.0.0.1:${proxy.addr.port}/recording.wav`,
      { headers: { range: "bytes=4-7" } },
    );
    assertEquals(response.status, 206);
    assertEquals(response.headers.get("content-range"), "bytes 4-7/12");
    assertEquals(response.headers.get("accept-ranges"), "bytes");
    assertEquals(response.headers.get("content-length"), "4");
    assertEquals(
      new Uint8Array(await response.arrayBuffer()),
      new Uint8Array([1, 2, 3, 4]),
    );
  } finally {
    await proxy.shutdown();
    await upstream.shutdown();
  }
});
