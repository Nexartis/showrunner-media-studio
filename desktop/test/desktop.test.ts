// SPDX-License-Identifier: MIT
import { assert, assertEquals, assertThrows } from "jsr:@std/assert";
import { join } from "node:path";
import { brotliCompressSync, deflateSync, gzipSync, inflateSync } from "node:zlib";
import { probeHttpOrigin, resolveStudioOrigin } from "../src/attach.ts";
import {
  acquireDesktopInstanceLock,
  classifyDesktopInstance,
  createDesktopHandler,
  desktopLockPath,
  probeHardwareAcceleration,
  probePortInUse,
  releaseDesktopInstanceLock,
  updateDesktopInstanceLockPort,
} from "../src/server.ts";
import {
  BUNDLED_STUDIO_PORT,
  buildBundledRuntimeEnv,
  isIsolatedRuntimeLaunch,
  planBundledRuntime,
  resolveDesktopDataDir,
  resolveNodeCompileCacheDir,
  resolveRuntimeFontDir,
} from "../src/runtime.ts";
import { isIsolatedDesktopLaunch } from "../main.ts";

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

  const connectRes = await handler(
    localRequest(
      "http://127.0.0.1:5180/open?url=" +
        encodeURIComponent("showrunner://connect?site=https://showrunner.link"),
    ),
  );
  assertEquals(connectRes.status, 302);
  const connectLoc = connectRes.headers.get("location");
  assert(connectLoc !== null);
  const parsedConnect = new URL(connectLoc);
  assertEquals(parsedConnect.searchParams.get("station"), "connect");
  assertEquals(parsedConnect.searchParams.get("site"), "https://showrunner.link");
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
    localRequest("http://127.0.0.1:5180/health", {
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
    localRequest("http://127.0.0.1:5180/health", {
      method: "OPTIONS",
      headers: { origin: "http://127.0.0.1:5173" },
    }),
  );
  assertEquals(res.status, 204);
  assertEquals(
    res.headers.get("access-control-allow-origin"),
    "http://127.0.0.1:5173",
  );

  const getRes = await handler(
    localRequest("http://127.0.0.1:5180/health", {
      method: "GET",
      headers: {
        origin: "http://127.0.0.1:5173",
      },
    }),
  );
  assertEquals(getRes.status, 200);
  assertEquals(
    getRes.headers.get("access-control-allow-origin"),
    "http://127.0.0.1:5173",
  );
});

Deno.test("planBundledRuntime finds the shipped runtime and refuses a bundle without one", () => {
  const root = Deno.makeTempDirSync();
  const contents = join(root, "Showrunner.app", "Contents");
  Deno.mkdirSync(join(contents, "MacOS"), { recursive: true });
  Deno.mkdirSync(join(contents, "Resources", "StudioRuntime", "build"), { recursive: true });
  Deno.writeTextFileSync(join(contents, "Resources", "StudioRuntime", "node"), "");
  Deno.writeTextFileSync(join(contents, "Resources", "StudioRuntime", "build", "index.js"), "");

  const plan = planBundledRuntime(join(contents, "MacOS", "laufey_webview"), "darwin");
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
      return new Response(new Uint8Array(compressed), {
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

Deno.test("planBundledRuntime resolves Linux / Omarchy portable bundle layout and XDG data dir", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-linux-bundle-" });
  try {
    const execPath = join(temp, "bin", "Showrunner-MediaStudio");
    const runtimeRoot = join(temp, "StudioRuntime");
    await Deno.mkdir(join(temp, "bin"), { recursive: true });
    await Deno.mkdir(join(runtimeRoot, "build"), { recursive: true });
    await Deno.writeTextFile(execPath, "");
    await Deno.writeTextFile(join(runtimeRoot, "node"), "");
    await Deno.writeTextFile(join(runtimeRoot, "build", "index.js"), "");

    const plan = planBundledRuntime(execPath, "linux");
    assert(plan !== null);
    assertEquals(plan!.runtimeRoot, runtimeRoot);
    assertEquals(plan!.port, BUNDLED_STUDIO_PORT);
    assert(plan!.dataDir.includes("showrunner-mediastudio"));

    const xdgDir = resolveDesktopDataDir("linux", {
      get: (k: string) =>
        k === "XDG_DATA_HOME" ? "/tmp/xdg-test" : k === "HOME" ? "/tmp/home" : undefined,
    });
    assertEquals(xdgDir, "/tmp/xdg-test/showrunner-mediastudio/data");

    const explicitDir = resolveDesktopDataDir("linux", {
      get: (k: string) =>
        k === "MEDIA_STUDIO_DATA_DIR"
          ? "/srv/studio-data"
          : k === "XDG_DATA_HOME"
          ? "/tmp/xdg-test"
          : "/tmp/home",
    });
    assertEquals(explicitDir, "/srv/studio-data");
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});

Deno.test("updateDesktopInstanceLockPort syncs QuickJS ephemeral port for single-instance detection", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-lock-port-" });
  try {
    const lockPath = desktopLockPath(temp);
    const first = await acquireDesktopInstanceLock({
      lockPath,
      port: 5180,
      checkout: temp,
      pid: 424242,
      portInUse: async () => false,
      instanceResponding: async () => false,
    });
    assertEquals(first.status, "acquired");

    // Non-owner PID cannot mutate the lock port.
    assertEquals(await updateDesktopInstanceLockPort(lockPath, 43081, 999999), false);
    // Owner PID updates the lock port atomically.
    assertEquals(await updateDesktopInstanceLockPort(lockPath, 43081, 424242), true);

    const probedPorts: number[] = [];
    const second = await acquireDesktopInstanceLock({
      lockPath,
      port: 5180,
      checkout: temp,
      pid: 424243,
      instanceResponding: async (p) => {
        probedPorts.push(p);
        return p === 43081;
      },
    });
    assertEquals(second, { status: "existing", pid: 424242, port: 43081 });
    assertEquals(probedPorts, [43081]);
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});

Deno.test("createDesktopHandler allows top-level cross-site navigate GET for 1-click pairing while blocking cross-site API/POST", async () => {
  const { createDesktopHandler } = await import("../src/server.ts");
  const upstream = Deno.serve({ hostname: "127.0.0.1", port: 0 }, () =>
    new Response("<html>ok</html>", { headers: { "content-type": "text/html" } })
  );
  const addr = upstream.addr as Deno.NetAddr;
  try {
    const handler = createDesktopHandler({
      studioOrigin: `http://127.0.0.1:${addr.port}`,
      desktopOrigin: "http://127.0.0.1:5180",
    });

    const navRes = await handler(
      new Request("http://127.0.0.1:5180/?pair=1", {
        method: "GET",
        headers: {
          host: "127.0.0.1:5180",
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
      }),
    );
    assertEquals(navRes.status, 200);
    await navRes.body?.cancel();

    const apiRes = await handler(
      new Request("http://127.0.0.1:5180/api/local/showrunner/connection", {
        method: "GET",
        headers: {
          host: "127.0.0.1:5180",
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "cors",
        },
      }),
    );
    assertEquals(apiRes.status, 403);
    await apiRes.body?.cancel();

    const postRes = await handler(
      new Request("http://127.0.0.1:5180/?pair=1", {
        method: "POST",
        headers: {
          host: "127.0.0.1:5180",
          "sec-fetch-site": "cross-site",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
      }),
    );
    assertEquals(postRes.status, 403);
    await postRes.body?.cancel();
  } finally {
    await upstream.shutdown();
  }
});

Deno.test("desktop proxy preserves X-Frame-Options DENY / frame-ancestors none and drops untrusted Referer", async () => {
  const seenReferers: (string | null)[] = [];
  const upstream = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (req) => {
      seenReferers.push(req.headers.get("referer"));
      return new Response("authorize", {
        headers: {
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
        },
      });
    },
  );
  try {
    const handler = createDesktopHandler({
      studioOrigin: `http://127.0.0.1:${upstream.addr.port}`,
      desktopOrigin: "http://127.0.0.1:49200",
    });
    const res1 = await handler(
      new Request("http://127.0.0.1:49200/oauth/authorize", {
        headers: {
          host: "127.0.0.1:49200",
          referer: "https://evil.example/phish",
        },
      }),
    );
    assertEquals(res1.headers.get("x-frame-options"), "DENY");
    assert(res1.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"));
    await res1.text();
    assertEquals(seenReferers[0], null);

    const res2 = await handler(
      new Request("http://127.0.0.1:49200/oauth/authorize", {
        headers: {
          host: "127.0.0.1:49200",
          referer: "http://127.0.0.1:49200/settings",
        },
      }),
    );
    await res2.text();
    assertEquals(seenReferers[1], `http://127.0.0.1:${upstream.addr.port}/settings`);
  } finally {
    await upstream.shutdown();
  }
});

Deno.test("desktop proxy streams a chunked source beyond its JSON buffer", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  let received = 0;
  const upstream = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    async (request) => {
      for await (const bytes of request.body!) received += bytes.byteLength;
      return new Response("accepted");
    },
  );
  try {
    const handler = createDesktopHandler({
      studioOrigin: `http://127.0.0.1:${upstream.addr.port}`,
    });
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ === 65) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const result = await handler(
      localRequest("http://127.0.0.1:5180/api/local/intake/source/stream", {
        method: "POST",
        headers: { origin: "http://127.0.0.1:5180", "content-type": "video/mp4" },
        body,
        duplex: "half",
      } as RequestInit),
    );
    assertEquals(result.status, 200);
    assertEquals(await result.text(), "accepted");
    assertEquals(received, 65 * chunk.byteLength);
  } finally {
    await upstream.shutdown();
  }
});

Deno.test("desktop refresh accepts allowlisted local Studio ports while still refusing unlisted ports and desktop port", async () => {
  const studio = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen: () => {} },
    (request) =>
      new URL(request.url).pathname === "/api/health"
        ? Response.json({
          ok: true,
          data: { service: "musicvideoshow-media-studio", status: "ok" },
        })
        : new Response("studio on allowlisted port"),
  );
  const dynamicPort = studio.addr.port;
  try {
    const candidateOrigin = `http://127.0.0.1:${dynamicPort}`;
    const handler = createDesktopHandler({
      studioOrigin: "http://127.0.0.1:5276",
      desktopOrigin: "http://127.0.0.1:5180",
      allowedStudioPorts: [5191, 5176, 5173, 5276, 4173, 4176, dynamicPort, 5180],
      resolveStudioOrigin: () => candidateOrigin,
    });

    const okRes = await handler(
      localRequest("http://127.0.0.1:5180/__desktop/studio-status"),
    );
    const okData = await okRes.json();
    assertEquals(okData.ready, true);
    assertEquals(okData.targetOrigin, `http://127.0.0.1:${dynamicPort}`);
    assertEquals(okData.originRefusal, undefined);

    // Unlisted port is still refused.
    const refusedHandler = createDesktopHandler({
      studioOrigin: "http://127.0.0.1:5276",
      desktopOrigin: "http://127.0.0.1:5180",
      allowedStudioPorts: [5191, 5176, 5173, 5276, 4173, 4176],
      resolveStudioOrigin: () => "http://127.0.0.1:59997",
    });
    const badRes = await refusedHandler(
      localRequest("http://127.0.0.1:5180/__desktop/studio-status"),
    );
    const badData = await badRes.json();
    assertEquals(badData.targetOrigin, "http://127.0.0.1:5276");
    assertEquals(badData.originRefusal.errorClass, "desktop_studio_origin_port_invalid");

    // Desktop's own port (5180) is stripped from allowlist and refused.
    const selfLoopHandler = createDesktopHandler({
      studioOrigin: "http://127.0.0.1:5276",
      desktopOrigin: "http://127.0.0.1:5180",
      allowedStudioPorts: [5180, 5191],
      resolveStudioOrigin: () => "http://127.0.0.1:5180",
    });
    const loopRes = await selfLoopHandler(
      localRequest("http://127.0.0.1:5180/__desktop/studio-status"),
    );
    const loopData = await loopRes.json();
    assertEquals(loopData.targetOrigin, "http://127.0.0.1:5276");
    assertEquals(loopData.originRefusal.errorClass, "desktop_studio_origin_port_invalid");
  } finally {
    await studio.shutdown();
  }
});

Deno.test("MEDIA_STUDIO_DISABLE_AUTOPILOT=1 does not trigger strict isolated test mode", () => {
  const envOf = (record: Record<string, string>) => ({
    get: (k: string) => record[k],
  });

  assertEquals(isIsolatedDesktopLaunch(envOf({ MEDIA_STUDIO_DISABLE_AUTOPILOT: "1" })), false);
  assertEquals(isIsolatedRuntimeLaunch(envOf({ MEDIA_STUDIO_DISABLE_AUTOPILOT: "1" })), false);

  assertEquals(isIsolatedDesktopLaunch(envOf({ MEDIA_STUDIO_ISOLATED_TEST: "1" })), true);
  assertEquals(isIsolatedRuntimeLaunch(envOf({ MEDIA_STUDIO_ISOLATED_TEST: "1" })), true);

  assertEquals(isIsolatedDesktopLaunch(envOf({ MEDIA_STUDIO_REQUIRE_FRESH: "1" })), true);
  assertEquals(isIsolatedRuntimeLaunch(envOf({ MEDIA_STUDIO_REQUIRE_FRESH: "1" })), true);
});

Deno.test("buildBundledRuntimeEnv configures Linux disk-backed TMPDIR, MALLOC_ARENA_MAX, font dir, and env forwarding", () => {
  const plan = {
    runtimeRoot: "/opt/showrunner-mediastudio/StudioRuntime",
    nodePath: "/opt/showrunner-mediastudio/StudioRuntime/node",
    entryPath: "/opt/showrunner-mediastudio/StudioRuntime/build/index.js",
    dataDir: "/home/alice/.local/share/showrunner-mediastudio/data",
    port: 5191,
  };
  const inputEnv: Record<string, string> = {
    HOME: "/home/alice",
    TMPDIR: "/tmp",
    SHOWRUNNER_BASE_URL: "https://showrunner.example",
    SHOWRUNNER_ALLOWED_ORIGINS: "https://showrunner.example,https://backup.example",
    MEDIA_STUDIO_VAAPI_DEVICE: "/dev/dri/renderD129",
    LIBVA_DRIVER_NAME: "radeonsi",
    LIBVA_DRIVERS_PATH: "/usr/lib/dri",
    DJ_SETS_VIDEO_ENCODER: "h264_vaapi",
    MEDIA_STUDIO_DISABLE_AUTOPILOT: "1",
    MEDIA_STUDIO_DATA_DIR: "/home/alice/.local/share/showrunner-mediastudio/data",
    MEDIA_STUDIO_INTAKE_ROOT: "/mnt/media/intake",
    MEDIA_STUDIO_ARTIFACT_ROOT: "/mnt/media/artifacts",
    MEDIA_STUDIO_FFMPEG_THREADS: "6",
  };
  const envObj = { get: (k: string) => inputEnv[k] };

  const built = buildBundledRuntimeEnv({
    plan,
    origin: "http://127.0.0.1:5191",
    os: "linux",
    env: envObj,
    ffmpeg: { ffmpeg: "/usr/bin/ffmpeg", ffprobe: "/usr/bin/ffprobe", extraPathDirs: ["/usr/bin"] },
    pathExists: (p) => p === "/opt/showrunner-mediastudio/StudioRuntime/build/client/fonts",
  });

  // /tmp tmpfs is replaced with disk-backed <dataDir>/tmp on Linux
  assertEquals(built.TMPDIR, "/home/alice/.local/share/showrunner-mediastudio/data/tmp");
  assertEquals(built.MALLOC_ARENA_MAX, "2");
  assertEquals(built.MEDIA_STUDIO_FONT_DIR, "/opt/showrunner-mediastudio/StudioRuntime/build/client/fonts");
  assertEquals(built.SHOWRUNNER_ALLOWED_ORIGINS, inputEnv.SHOWRUNNER_ALLOWED_ORIGINS);
  assertEquals(built.MEDIA_STUDIO_VAAPI_DEVICE, "/dev/dri/renderD129");
  assertEquals(built.LIBVA_DRIVER_NAME, "radeonsi");
  assertEquals(built.LIBVA_DRIVERS_PATH, "/usr/lib/dri");
  assertEquals(built.DJ_SETS_VIDEO_ENCODER, "h264_vaapi");
  assertEquals(built.MEDIA_STUDIO_DISABLE_AUTOPILOT, "1");
  assertEquals(built.MEDIA_STUDIO_DATA_DIR, inputEnv.MEDIA_STUDIO_DATA_DIR);
  assertEquals(built.MEDIA_STUDIO_INTAKE_ROOT, "/mnt/media/intake");
  assertEquals(built.MEDIA_STUDIO_INCOMING_ROOT, "/mnt/media/intake");
  assertEquals(built.MEDIA_STUDIO_ARTIFACT_ROOT, "/mnt/media/artifacts");
  assertEquals(
    built.MEDIA_STUDIO_SOURCE_ROOTS_JSON,
    JSON.stringify(["/mnt/media/intake", "/mnt/media/artifacts"]),
  );
  assertEquals(
    built.MEDIA_STUDIO_CURATION_ROOTS_JSON,
    JSON.stringify(["/mnt/media/intake"]),
  );
  assertEquals(built.MEDIA_STUDIO_FFMPEG_THREADS, "6");

  // Falls back to static/fonts when build/client/fonts is absent
  assertEquals(
    resolveRuntimeFontDir(plan.runtimeRoot, () => false),
    "/opt/showrunner-mediastudio/StudioRuntime/static/fonts",
  );
});

Deno.test("buildBundledRuntimeEnv sets disk-backed NODE_COMPILE_CACHE, storage config, ONNX dir, and thread/concurrency overrides", () => {
  const plan = {
    runtimeRoot: "/opt/showrunner-mediastudio/StudioRuntime",
    nodePath: "/opt/showrunner-mediastudio/StudioRuntime/node",
    entryPath: "/opt/showrunner-mediastudio/StudioRuntime/build/index.js",
    dataDir: "/home/alice/.local/share/showrunner-mediastudio/data",
    port: 5191,
  };
  const emptyEnv = { get: () => undefined };
  const defaults = buildBundledRuntimeEnv({
    plan,
    origin: "http://127.0.0.1:5191",
    os: "linux",
    env: emptyEnv,
    ffmpeg: { ffmpeg: "/usr/bin/ffmpeg", ffprobe: "/usr/bin/ffprobe", extraPathDirs: ["/usr/bin"] },
    pathExists: () => true,
  });
  assertEquals(defaults.MEDIA_STUDIO_DATA_DIR, plan.dataDir);
  assertEquals(
    defaults.MEDIA_STUDIO_STORAGE_CONFIG_PATH,
    "/home/alice/.local/share/showrunner-mediastudio/data/storage-locations.json",
  );
  assertEquals(
    defaults.MEDIA_STUDIO_ONNX_MODEL_DIR,
    "/home/alice/.local/share/showrunner-mediastudio/data/models/onnx",
  );
  assertEquals(
    defaults.NODE_COMPILE_CACHE,
    "/home/alice/.local/share/showrunner-mediastudio/data/cache/node-compile-cache",
  );

  // Reject /tmp, /tmp/..., and unnormalized tmpfs paths for NODE_COMPILE_CACHE
  for (const tmpPath of ["/tmp", "/tmp/", "/tmp/node-cache", "//tmp/node-cache", "/tmp/../tmp/node-cache"]) {
    assertEquals(
      resolveNodeCompileCacheDir(plan.dataDir, { get: (k) => (k === "NODE_COMPILE_CACHE" ? tmpPath : undefined) }),
      "/home/alice/.local/share/showrunner-mediastudio/data/cache/node-compile-cache",
    );
    const builtWithTmp = buildBundledRuntimeEnv({
      plan,
      origin: "http://127.0.0.1:5191",
      os: "linux",
      env: { get: (k) => (k === "NODE_COMPILE_CACHE" ? tmpPath : undefined) },
      ffmpeg: { ffmpeg: "/usr/bin/ffmpeg", ffprobe: "/usr/bin/ffprobe", extraPathDirs: ["/usr/bin"] },
      pathExists: () => true,
    });
    assertEquals(
      builtWithTmp.NODE_COMPILE_CACHE,
      "/home/alice/.local/share/showrunner-mediastudio/data/cache/node-compile-cache",
    );
  }

  // Honor disk-backed NODE_COMPILE_CACHE override and forward ONNX/Sharp concurrency env vars
  const customEnv: Record<string, string> = {
    NODE_COMPILE_CACHE: "/home/alice/.cache/node-compile-cache",
    MEDIA_STUDIO_ONNX_THREADS: "4",
    MEDIA_STUDIO_SHARP_CONCURRENCY: "2",
  };
  const customBuilt = buildBundledRuntimeEnv({
    plan,
    origin: "http://127.0.0.1:5191",
    os: "linux",
    env: { get: (k) => customEnv[k] },
    ffmpeg: { ffmpeg: "/usr/bin/ffmpeg", ffprobe: "/usr/bin/ffprobe", extraPathDirs: ["/usr/bin"] },
    pathExists: () => true,
  });
  assertEquals(customBuilt.NODE_COMPILE_CACHE, "/home/alice/.cache/node-compile-cache");
  assertEquals(customBuilt.MEDIA_STUDIO_ONNX_THREADS, "4");
  assertEquals(customBuilt.MEDIA_STUDIO_SHARP_CONCURRENCY, "2");
});

Deno.test("probeHardwareAcceleration requires R/W permission on MEDIA_STUDIO_VAAPI_DEVICE on Linux", async () => {
  if (Deno.build.os !== "linux") return;
  if (typeof Deno.uid === "function" && Deno.uid() === 0) return;

  const temp = await Deno.makeTempDir({ prefix: "desktop-vaapi-perm-" });
  const prevVaapiDevice = Deno.env.get("MEDIA_STUDIO_VAAPI_DEVICE");
  try {
    const fakeFfmpeg = join(temp, "fake-ffmpeg.sh");
    await Deno.writeTextFile(
      fakeFfmpeg,
      "#!/usr/bin/env bash\necho ' V..... h264_vaapi           H.264/AVC (VAAPI)'\n",
    );
    await Deno.chmod(fakeFfmpeg, 0o755);

    const fakeDevice = join(temp, "renderD128");
    await Deno.writeTextFile(fakeDevice, "");
    await Deno.chmod(fakeDevice, 0o000);
    Deno.env.set("MEDIA_STUDIO_VAAPI_DEVICE", fakeDevice);

    assertEquals(await probeHardwareAcceleration(fakeFfmpeg), "software");

    await Deno.chmod(fakeDevice, 0o600);
    assertEquals(await probeHardwareAcceleration(fakeFfmpeg), "vaapi");
  } finally {
    if (prevVaapiDevice === undefined) {
      Deno.env.delete("MEDIA_STUDIO_VAAPI_DEVICE");
    } else {
      Deno.env.set("MEDIA_STUDIO_VAAPI_DEVICE", prevVaapiDevice);
    }
    await Deno.chmod(join(temp, "renderD128"), 0o600).catch(() => {});
    await Deno.remove(temp, { recursive: true });
  }
});
