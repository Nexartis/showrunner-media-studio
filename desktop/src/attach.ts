// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { join } from "node:path";

export interface StudioAttachResult {
  ok: boolean;
  origin: string;
  isDev: boolean;
  error?: string;
}

export const STUDIO_SERVICE_ID = "musicvideoshow-media-studio";

export async function probeHttpOrigin(
  origin: string,
  timeoutMs = 2000,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = new URL(origin);
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.pathname !== "/" || url.search ||
      url.hash
    ) return false;
    const res = await fetch(`${url.origin}/api/health`, {
      method: "GET",
      signal: controller.signal,
      redirect: "manual",
    });
    if (
      !res.ok ||
      res.headers.get("content-type")?.split(";")[0].trim() !==
        "application/json" ||
      !res.body
    ) return false;
    // The probe consumes only a small identity document, never an arbitrary page.
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0, text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16 * 1024) return false;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const body = JSON.parse(text);
    return body?.ok === true && body?.data?.service === STUDIO_SERVICE_ID &&
      body?.data?.status === "ok";
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function resolveStudioOrigin(
  workspaceRoot?: string,
): Promise<StudioAttachResult> {
  const candidates: string[] = [];

  // 1. Explicit env var override
  const envOrigin = Deno.env.get("MEDIA_STUDIO_ORIGIN");
  if (envOrigin) {
    const ok = await probeHttpOrigin(envOrigin);
    return {
      ok,
      origin: envOrigin,
      isDev: true,
      ...(ok ? {} : { error: "studio_server_unreachable" }),
    };
  }

  // 2. Discover from .ozzydev/ports.json if workspace provided
  if (workspaceRoot) {
    try {
      const portsPath = join(workspaceRoot, ".ozzydev", "ports.json");
      const text = await Deno.readTextFile(portsPath);
      const data = JSON.parse(text);
      if (data.ports?.roles?.["media-studio"]) {
        candidates.push(`http://127.0.0.1:${data.ports.roles["media-studio"]}`);
      }
    } catch {
      // ignore missing/unreadable ports.json
    }
  }

  // 3. Standard Vite / SvelteKit dev & preview defaults
  candidates.push("http://127.0.0.1:5276");
  candidates.push("http://127.0.0.1:5173");
  candidates.push("http://127.0.0.1:5176");
  // The bundled Studio runtime (Contents/Frameworks/StudioRuntime) binds here.
  candidates.push("http://127.0.0.1:5191");
  candidates.push("http://127.0.0.1:4173");
  candidates.push("http://127.0.0.1:4176");
  candidates.push("http://localhost:5173");
  candidates.push("http://localhost:5176");

  for (const origin of candidates) {
    const isUp = await probeHttpOrigin(origin);
    if (isUp) {
      return {
        ok: true,
        origin,
        isDev: ["5173", "5176", "5276"].includes(new URL(origin).port),
      };
    }
  }

  return {
    ok: false,
    origin: candidates[0] || "http://127.0.0.1:5173",
    isDev: true,
    error: "studio_server_unreachable",
  };
}
