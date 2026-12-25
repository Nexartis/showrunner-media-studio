// SPDX-License-Identifier: MIT
import { join } from "node:path";

export interface StudioAttachResult {
  ok: boolean;
  origin: string;
  isDev: boolean;
  error?: string;
}

export const STUDIO_SERVICE_ID = "musicvideoshow-media-studio";

export const DEFAULT_STUDIO_PORTS = [
  5191,
  5176,
  5173,
  5276,
  4173,
  4176,
] as const;

export async function probeHttpOrigin(
  origin: string,
  timeoutMs = 2000,
  launchNonce?: string,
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
      headers: launchNonce ? { "x-sidecar-nonce": launchNonce } : undefined,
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
      body?.data?.status === "ok" &&
      (!launchNonce || body.data.ownership === "confirmed");
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function resolveOzzyStudioPort(
  workspaceRoot?: string,
  strict = false,
): Promise<number | null> {
  if (!workspaceRoot) return null;
  try {
    const portsPath = join(workspaceRoot, ".ozzydev", "ports.json");
    const text = await Deno.readTextFile(portsPath);
    const data = JSON.parse(text);
    const raw = data?.ports?.roles?.["media-studio"];
    const parsed = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  } catch (error) {
    if (strict && !(error instanceof Deno.errors.NotFound)) throw error;
    // Discovery normally tolerates missing/unreadable ports.json.
  }
  return null;
}

export async function resolveAllowedStudioPorts(
  workspaceRoot?: string,
): Promise<string[]> {
  const ports = new Set<string>();
  const ozzyPort = await resolveOzzyStudioPort(workspaceRoot, false);
  if (ozzyPort !== null) ports.add(String(ozzyPort));
  for (const port of DEFAULT_STUDIO_PORTS) {
    ports.add(String(port));
  }
  return [...ports];
}

async function localStudioOrigins(workspaceRoot?: string, strict = false): Promise<string[]> {
  const candidates = new Set<string>();
  const ozzyPort = await resolveOzzyStudioPort(workspaceRoot, strict);
  if (ozzyPort !== null) {
    candidates.add(`http://127.0.0.1:${ozzyPort}`);
  }

  // Known local Studio ports (bundled StudioRuntime 5191 + standard Vite/SvelteKit dev/preview defaults)
  for (const port of DEFAULT_STUDIO_PORTS) {
    candidates.add(`http://127.0.0.1:${port}`);
  }
  candidates.add("http://localhost:5173");
  candidates.add("http://localhost:5176");

  return [...candidates];
}

// In disabled mode never contact a prior Studio over HTTP, even to discover it:
// an old server's request hook may itself start automation. Only a refused local
// TCP connection is evidence that the candidate is vacant.
export async function requireFreshStudio(
  origin: string,
  workspaceRoot?: string,
): Promise<void> {
  if (Deno.env.get("MEDIA_STUDIO_ORIGIN")) {
    throw new Error("studio_isolation_origin_override");
  }
  const candidates = new Set([origin, ...await localStudioOrigins(workspaceRoot, true)]);
  for (const candidate of candidates) {
    const { hostname, port } = new URL(candidate);
    if (!["127.0.0.1", "localhost"].includes(hostname) || !port) {
      throw new Error("studio_isolation_invalid_candidate");
    }
    try {
      const conn = await Deno.connect({
        hostname, port: Number(port), signal: AbortSignal.timeout(800),
      });
      conn.close();
    } catch (error) {
      if (error instanceof Deno.errors.ConnectionRefused) continue;
      throw error;
    }
    throw new Error("studio_isolation_port_occupied");
  }
}

export async function resolveStudioOrigin(
  workspaceRoot?: string,
): Promise<StudioAttachResult> {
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

  const candidates = await localStudioOrigins(workspaceRoot);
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
