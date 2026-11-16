// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { join } from "node:path";

export interface StudioAttachResult {
  ok: boolean;
  origin: string;
  isDev: boolean;
  error?: string;
}

export async function probeHttpOrigin(origin: string, timeoutMs = 2000): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(`${origin}/`, {
      method: "GET",
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.status >= 200 && res.status < 500;
  } catch {
    return false;
  }
}

export async function resolveStudioOrigin(workspaceRoot?: string): Promise<StudioAttachResult> {
  const candidates: string[] = [];

  // 1. Explicit env var override
  const envOrigin = Deno.env.get("MEDIA_STUDIO_ORIGIN");
  if (envOrigin) candidates.push(envOrigin);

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
      return { ok: true, origin, isDev: origin.includes("5173") };
    }
  }

  return {
    ok: false,
    origin: candidates[0] || "http://127.0.0.1:5173",
    isDev: true,
    error: "studio_server_unreachable",
  };
}
