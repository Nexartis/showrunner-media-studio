// SPDX-License-Identifier: MIT
import { assertEquals } from "jsr:@std/assert";
import {
  DEFAULT_STUDIO_PORTS,
  probeHttpOrigin,
  resolveAllowedStudioPorts,
  resolveStudioOrigin,
  STUDIO_SERVICE_ID,
} from "../src/attach.ts";

async function withServer(
  handler: Deno.ServeHandler,
  run: (origin: string) => Promise<void>,
) {
  const server = Deno.serve({
    hostname: "127.0.0.1",
    port: 0,
    onListen: () => {},
  }, handler);
  try {
    await run(`http://127.0.0.1:${server.addr.port}`);
  } finally {
    await server.shutdown();
  }
}

Deno.test("studio attachment requires exact healthy service identity", async () => {
  for (
    const response of [
      () =>
        new Response("foreign HTML", {
          headers: { "content-type": "text/html" },
        }),
      () =>
        Response.json({
          ok: true,
          data: { service: "foreign-console", status: "ok" },
        }),
      () =>
        Response.json({
          ok: true,
          data: { service: STUDIO_SERVICE_ID, status: "degraded" },
        }),
      () =>
        Response.json({
          ok: false,
          data: { service: STUDIO_SERVICE_ID, status: "ok" },
        }),
      () =>
        Response.json({
          ok: true,
          data: { service: STUDIO_SERVICE_ID, status: "ok" },
        }, { status: 503 }),
      () =>
        new Response("{", { headers: { "content-type": "application/json" } }),
      () =>
        Response.json({
          ok: true,
          data: { service: STUDIO_SERVICE_ID, status: "ok" },
          padding: "x".repeat(17000),
        }),
    ]
  ) {
    await withServer(
      () => response(),
      async (origin) => assertEquals(await probeHttpOrigin(origin), false),
    );
  }
  await withServer((request) => {
    assertEquals(new URL(request.url).pathname, "/api/health");
    return Response.json({
      ok: true,
      data: { service: STUDIO_SERVICE_ID, status: "ok" },
    });
  }, async (origin) => assertEquals(await probeHttpOrigin(origin), true));
});

Deno.test("studio attachment rejects redirects without following them", async () => {
  let followed = 0;
  await withServer(() => {
    followed++;
    return Response.json({
      ok: true,
      data: { service: STUDIO_SERVICE_ID, status: "ok" },
    });
  }, async (target) => {
    await withServer(
      () => Response.redirect(target, 302),
      async (origin) => assertEquals(await probeHttpOrigin(origin), false),
    );
  });
  assertEquals(followed, 0);
});

Deno.test("studio attachment refuses nonlocal URLs before network access", async () => {
  for (
    const origin of [
      "https://example.com",
      "http://127.0.0.1:5276/path",
      "http://name:password@127.0.0.1:5276",
      "http://127.0.0.1:5276?query=1",
    ]
  ) {
    assertEquals(await probeHttpOrigin(origin), false);
  }
});

Deno.test("explicit studio origin is identity checked without selecting another server", async () => {
  const previous = Deno.env.get("MEDIA_STUDIO_ORIGIN");
  try {
    await withServer(
      () =>
        Response.json({ ok: true, data: { service: "foreign", status: "ok" } }),
      async (origin) => {
        Deno.env.set("MEDIA_STUDIO_ORIGIN", origin);
        const result = await resolveStudioOrigin();
        assertEquals(result.ok, false);
        assertEquals(result.origin, origin);
      },
    );
    await withServer(
      () =>
        Response.json({
          ok: true,
          data: { service: STUDIO_SERVICE_ID, status: "ok" },
        }),
      async (origin) => {
        Deno.env.set("MEDIA_STUDIO_ORIGIN", origin);
        const result = await resolveStudioOrigin();
        assertEquals(result.ok, true);
        assertEquals(result.origin, origin);
      },
    );
  } finally {
    if (previous === undefined) Deno.env.delete("MEDIA_STUDIO_ORIGIN");
    else Deno.env.set("MEDIA_STUDIO_ORIGIN", previous);
  }
});

Deno.test("resolveAllowedStudioPorts includes all default local Studio ports plus configured ozzyPort", async () => {
  const temp = await Deno.makeTempDir({ prefix: "desktop-ozzy-ports-" });
  try {
    const defaultPorts = await resolveAllowedStudioPorts(temp);
    for (const port of DEFAULT_STUDIO_PORTS) {
      assertEquals(defaultPorts.includes(String(port)), true);
    }

    await Deno.mkdir(`${temp}/.ozzydev`, { recursive: true });
    await Deno.writeTextFile(
      `${temp}/.ozzydev/ports.json`,
      JSON.stringify({ ports: { roles: { "media-studio": 5299 } } }),
    );
    const withOzzy = await resolveAllowedStudioPorts(temp);
    assertEquals(withOzzy[0], "5299");
    for (const port of DEFAULT_STUDIO_PORTS) {
      assertEquals(withOzzy.includes(String(port)), true);
    }
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
});
