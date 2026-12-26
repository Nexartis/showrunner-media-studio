// SPDX-License-Identifier: MIT
import { accessSync, constants as fsConstants } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { isStreamingMediaUpload } from "../../src/lib/intake/media-upload.ts";
import { probeHttpOrigin } from "./attach.ts";

export type HardwareAcceleration = "videotoolbox" | "nvenc" | "vaapi" | "software" | "unknown";

export const DESKTOP_SERVICE_ID = "showrunner-media-studio-desktop";

/** How long a resolved studio origin is trusted before it is re-probed. */
const ORIGIN_RETRY_BACKOFF_MS = 1500;

export interface ServerOptions {
  studioOrigin: string;
  desktopOrigin?: string;
  workspaceRoot?: string;
  /**
   * Optional allowlist of loopback Studio ports accepted during post-boot
   * origin re-resolution (when no explicit MEDIA_STUDIO_ORIGIN or live bundled
   * runtime pins a single port). Omitting this pins strictly to `studioOrigin`'s
   * port.
   */
  allowedStudioPorts?: Iterable<number | string> | undefined;
  /**
   * Encoder capability probe. Omitted means the capability is genuinely
   * unknown — never inferred from the platform string.
   */
  probeHardwareAcceleration?:
    | (() => Promise<HardwareAcceleration> | HardwareAcceleration)
    | undefined;
  /**
   * Re-resolves the studio origin so a sidecar that starts *after* the desktop
   * container is still picked up. Called on a backoff, never per request.
   */
  resolveStudioOrigin?:
    | (() => Promise<string | null | undefined> | string | null | undefined)
    | undefined;
}

/**
 * Reports encoder capability by asking FFmpeg itself. A missing/hung binary is
 * `unknown`: the platform string is not evidence that VideoToolbox exists.
 */
export async function probeHardwareAcceleration(
  ffmpegPath = Deno.env.get("MEDIA_STUDIO_FFMPEG_PATH") ?? "ffmpeg",
  timeoutMs = 1500,
): Promise<HardwareAcceleration> {
  try {
    const child = new Deno.Command(ffmpegPath, {
      args: ["-hide_banner", "-encoders"],
      stdout: "piped",
      stderr: "null",
    }).spawn();
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Process already exited.
      }
    }, timeoutMs);
    try {
      const { code, stdout } = await child.output();
      if (code !== 0) return "unknown";
      const encoders = new TextDecoder().decode(stdout);
      if (/\bh264_videotoolbox\b/u.test(encoders)) return "videotoolbox";
      if (Deno.build.os === "linux") {
        const hasDevice = async (path: string): Promise<boolean> => {
          if (typeof accessSync === "function") {
            try {
              accessSync(path, fsConstants.R_OK | fsConstants.W_OK);
              return true;
            } catch (error) {
              const code = (error as { code?: string } | null)?.code;
              if (
                code === "EACCES" ||
                code === "EPERM" ||
                code === "ENOENT" ||
                code === "ENOTDIR"
              ) {
                return false;
              }
              // QuickJS Deno runtime may throw non-standard errors on char devices; fall back to POSIX test -r/-w.
            }
          }
          try {
            const res = await new Deno.Command("test", {
              args: ["-r", path, "-a", "-w", path],
              stdout: "null",
              stderr: "null",
            }).output();
            return res.code === 0;
          } catch {
            return false;
          }
        };
        if (/\bh264_nvenc\b/u.test(encoders) && (await hasDevice("/dev/nvidiactl"))) {
          return "nvenc";
        }
        const vaapiDevice = Deno.env.get("MEDIA_STUDIO_VAAPI_DEVICE")?.trim() || "/dev/dri/renderD128";
        if (/\bh264_vaapi\b/u.test(encoders) && (await hasDevice(vaapiDevice))) {
          return "vaapi";
        }
      }
      return "software";
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Binary absent, not executable, or probe timed out.
    return "unknown";
  }
}

/** Encoder support changes at most with the binary: one probe per process. */
export function createHardwareAccelerationProbe(
  probe: () => Promise<HardwareAcceleration> = () => probeHardwareAcceleration(),
): () => Promise<HardwareAcceleration> {
  let cached: HardwareAcceleration | null = null;
  return async () => {
    if (cached === null) cached = await probe();
    return cached;
  };
}

export interface DesktopInstanceLock {
  service: string;
  pid: number;
  port: number;
  runtimePort?: number;
  runtimeOrigin?: string;
  mcpUrl?: string;
  tokenPath?: string;
  checkout: string;
  startedAt: string;
}

export type DesktopInstanceVerdict =
  | { status: "acquired" }
  | { status: "existing"; pid?: number; port: number }
  | { status: "stale"; pid: number }
  | { status: "port_in_use"; port: number };

export type ProcessLiveness = "alive" | "dead" | "unknown";

export function desktopLockPath(workspaceRoot: string): string {
  return join(workspaceRoot, ".ozzydev", "media-studio-desktop.lock.json");
}

/**
 * `process.kill(pid, 0)` is liveness only, never a signal delivery. Deno gates
 * signals behind `--allow-run`, so a restricted allowlist answers `unknown`
 * (cannot prove death) instead of pretending the holder is dead.
 */
export function classifyProcessLiveness(pid: number): ProcessLiveness {
  if (!Number.isSafeInteger(pid) || pid < 1) return "dead";
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "EPERM") return "alive";
    if (code === "ESRCH") return "dead";
    return "unknown";
  }
}

export function isProcessAlive(pid: number): boolean {
  return classifyProcessLiveness(pid) === "alive";
}

/** Proves the holder is THIS desktop server by its health identity. */
export async function probeDesktopInstanceHealth(
  port: number,
  timeoutMs = 800,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: controller.signal,
    });
    if (!res.ok) return false;
    const body = await res.json();
    return body?.service === DESKTOP_SERVICE_ID;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pure ownership classification: a lock whose pid is still alive is the
 * existing instance; a dead pid is stale and may be reclaimed.
 */
export function classifyDesktopInstance(
  lock: Partial<DesktopInstanceLock> | null,
  port: number,
  isAlive: (pid: number) => boolean = isProcessAlive,
): DesktopInstanceVerdict {
  if (!lock || !Number.isSafeInteger(lock.pid) || (lock.pid ?? 0) < 1) {
    return { status: "acquired" };
  }
  const pid = lock.pid as number;
  if (!isAlive(pid)) return { status: "stale", pid };
  return { status: "existing", pid, port: lock.port ?? port };
}

export async function probePortInUse(
  port: number,
  hostname = "127.0.0.1",
  timeoutMs = 400,
): Promise<boolean> {
  const pending = Deno.connect({ hostname, port, transport: "tcp" });
  const timeout = new Promise<null>((resolve) =>
    setTimeout(() => resolve(null), timeoutMs)
  );
  try {
    const connection = await Promise.race([pending, timeout]);
    if (!connection) {
      pending.then((conn) => {
        try {
          conn.close();
        } catch {
          // Already gone.
        }
      }).catch(() => {});
      return false;
    }
    connection.close();
    return true;
  } catch {
    return false;
  }
}

async function readDesktopLock(
  lockPath: string,
): Promise<Partial<DesktopInstanceLock> | null> {
  try {
    return JSON.parse(await Deno.readTextFile(lockPath));
  } catch {
    return null;
  }
}

/**
 * Claims the single-instance lock before `Deno.serve`. Ownership is proven by
 * the holder's `/health` identity first (a pid alone is not proof, and Deno
 * cannot always signal it); a live pid + a held port is the fallback. A proven
 * holder is reported so the second launch exits cleanly instead of dying on
 * `AddrInUse`.
 */
export async function acquireDesktopInstanceLock(options: {
  lockPath: string;
  port: number;
  checkout: string;
  pid?: number;
  requireFresh?: boolean;
  isAlive?: (pid: number) => boolean;
  liveness?: (pid: number) => ProcessLiveness;
  portInUse?: (port: number) => Promise<boolean>;
  instanceResponding?: (port: number) => Promise<boolean>;
}): Promise<DesktopInstanceVerdict> {
  // An isolated launch cannot adopt, signal, or reclaim an existing owner.
  const lock = options.requireFresh ? null : await readDesktopLock(options.lockPath);
  const portInUse = options.portInUse ?? probePortInUse;
  const instanceResponding = options.instanceResponding ??
    probeDesktopInstanceHealth;
  const livenessOf = options.liveness ??
    (options.isAlive
      ? (pid: number) => (options.isAlive!(pid) ? "alive" : "dead")
      : classifyProcessLiveness);

  const healthPort = Number.isSafeInteger(lock?.port) && (lock?.port ?? 0) > 0
    ? (lock!.port as number)
    : options.port;
  const identityConfirmed = !options.requireFresh && await instanceResponding(healthPort);
  if (identityConfirmed) {
    return { status: "existing", pid: lock?.pid, port: healthPort };
  }

  if (lock && Number.isSafeInteger(lock.pid) && (lock.pid as number) > 0) {
    const holderPid = lock.pid as number;
    const state = livenessOf(holderPid);
    const holderPortHeld = healthPort === options.port
      ? await portInUse(options.port)
      : await portInUse(healthPort);
    if (state === "alive" && holderPortHeld) {
      return { status: "existing", pid: holderPid, port: healthPort };
    }
    if (state === "unknown" && holderPortHeld) {
      // Cannot prove the holder is dead: never steal its port.
      return { status: "port_in_use", port: options.port };
    }
    await Deno.remove(options.lockPath).catch(() => {});
  }

  if (await portInUse(options.port)) {
    return { status: "port_in_use", port: options.port };
  }
  const state: DesktopInstanceLock = {
    service: DESKTOP_SERVICE_ID,
    pid: options.pid ?? process.pid,
    port: options.port,
    checkout: options.checkout,
    startedAt: new Date().toISOString(),
  };
  const dir = dirname(options.lockPath);
  await Deno.mkdir(dir, { recursive: true, mode: 0o700 });
  if (options.requireFresh) {
    // Exclusive create also rejects unreadable or malformed prior lock files.
    await Deno.writeTextFile(options.lockPath, `${JSON.stringify(state, null, 2)}\n`, {
      mode: 0o600, createNew: true,
    });
    return { status: "acquired" };
  }
  const temp = `${options.lockPath}.${state.pid}.tmp`;
  await Deno.writeTextFile(temp, `${JSON.stringify(state, null, 2)}\n`, {
    mode: 0o600,
  });
  await Deno.rename(temp, options.lockPath);
  return { status: "acquired" };
}

/** Updates the recorded listening port and runtime discovery metadata on a lock owned by this process. */
export async function updateDesktopInstanceLockPort(
  lockPath: string,
  port: number,
  pid: number = process.pid,
  extra?: Partial<Pick<DesktopInstanceLock, "runtimePort" | "runtimeOrigin" | "mcpUrl" | "tokenPath">>,
): Promise<boolean> {
  if (!Number.isSafeInteger(port) || port < 1) return false;
  const lock = await readDesktopLock(lockPath);
  if (!lock || lock.pid !== pid) return false;
  const updated: DesktopInstanceLock = {
    service: lock.service ?? DESKTOP_SERVICE_ID,
    pid,
    port,
    ...(extra?.runtimePort ?? lock.runtimePort ? { runtimePort: extra?.runtimePort ?? lock.runtimePort } : {}),
    ...(extra?.runtimeOrigin ?? lock.runtimeOrigin ? { runtimeOrigin: extra?.runtimeOrigin ?? lock.runtimeOrigin } : {}),
    ...(extra?.mcpUrl ?? lock.mcpUrl ? { mcpUrl: extra?.mcpUrl ?? lock.mcpUrl } : {}),
    ...(extra?.tokenPath ?? lock.tokenPath ? { tokenPath: extra?.tokenPath ?? lock.tokenPath } : {}),
    checkout: lock.checkout ?? "",
    startedAt: lock.startedAt ?? new Date().toISOString(),
  };
  const temp = `${lockPath}.${pid}.port.tmp`;
  await Deno.writeTextFile(temp, `${JSON.stringify(updated, null, 2)}\n`, {
    mode: 0o600,
  });
  await Deno.rename(temp, lockPath);
  return true;
}

/** Removes the lock only when this process is recorded as its owner. */
export async function releaseDesktopInstanceLock(
  lockPath: string,
  pid: number = process.pid,
): Promise<boolean> {
  const lock = await readDesktopLock(lockPath);
  if (!lock || lock.pid !== pid) return false;
  await Deno.remove(lockPath).catch(() => {});
  return true;
}

/** Best-effort: bring an already-running desktop window back to the front. */
export async function focusExistingDesktopWindow(
  appName = "Showrunner Media Studio",
): Promise<boolean> {
  if (Deno.build.os === "darwin") {
    try {
      const { code } = await new Deno.Command("osascript", {
        args: ["-e", `tell application "${appName}" to activate`],
        stdout: "null",
        stderr: "null",
      }).output();
      return code === 0;
    } catch {
      return false;
    }
  }
  if (Deno.build.os === "linux") {
    // Hyprland 0.57+ / Omarchy 4.6 Lua dispatcher first, then legacy Hyprland
    // dispatch syntax, then X11/EWMH wmctrl fallback.
    try {
      const { code } = await new Deno.Command("hyprctl", {
        args: [
          "eval",
          'hl.dispatch(hl.dsp.window.focus("class:^(com\\.deno\\.desktop\\.showrunner-mediastudio|Showrunner-MediaStudio|showrunner-mediastudio)$"))',
        ],
        stdout: "null",
        stderr: "null",
      }).output();
      if (code === 0) return true;
    } catch {
      // Not running Hyprland 0.57+.
    }
    try {
      const { code } = await new Deno.Command("hyprctl", {
        args: [
          "dispatch",
          "focuswindow",
          "class:^(com\\.deno\\.desktop\\.showrunner-mediastudio|Showrunner-MediaStudio|showrunner-mediastudio)$",
        ],
        stdout: "null",
        stderr: "null",
      }).output();
      if (code === 0) return true;
    } catch {
      // Not running Hyprland.
    }
    try {
      const { code } = await new Deno.Command("wmctrl", {
        args: ["-a", appName],
        stdout: "null",
        stderr: "null",
      }).output();
      return code === 0;
    } catch {
      return false;
    }
  }
  return false;
}

function isLoopback(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

export type DesktopOriginErrorClass =
  | "desktop_studio_origin_invalid"
  | "desktop_studio_origin_not_loopback"
  | "desktop_studio_origin_port_invalid";

/** A classified refusal of a studio/proxy origin that is not the local studio. */
export class DesktopOriginError extends Error {
  constructor(
    readonly errorClass: DesktopOriginErrorClass,
    message: string,
  ) {
    super(message);
    this.name = "DesktopOriginError";
  }
}

function effectivePort(origin: URL): string {
  return origin.port || (origin.protocol === "https:" ? "443" : "80");
}

/**
 * The desktop proxy forwards to the local Studio only. `MEDIA_STUDIO_ORIGIN`
 * (and every re-resolved candidate) must therefore be an http(s) loopback
 * origin on the studio port — never an off-box host and never the desktop's own
 * port.
 */
function parseStudioOrigin(
  value: string,
  allowedPorts?: ReadonlySet<string>,
): URL {
  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    throw new DesktopOriginError(
      "desktop_studio_origin_invalid",
      `Studio origin is not a valid URL: ${value}`,
    );
  }
  if (origin.protocol !== "http:" && origin.protocol !== "https:") {
    throw new DesktopOriginError(
      "desktop_studio_origin_invalid",
      `Studio origin must use http or https: ${value}`,
    );
  }
  if (!isLoopback(origin.hostname)) {
    throw new DesktopOriginError(
      "desktop_studio_origin_not_loopback",
      `Studio origin must stay on loopback: ${value}`,
    );
  }
  if (allowedPorts && !allowedPorts.has(effectivePort(origin))) {
    const expected = [...allowedPorts].join(", ");
    throw new DesktopOriginError(
      "desktop_studio_origin_port_invalid",
      `Studio origin must stay on an allowed port (${expected}): ${value}`,
    );
  }
  return origin;
}

function loopbackOriginForPort(
  origin: URL,
  port?: string,
  alternatePort?: string,
): boolean {
  if (!isLoopback(origin.hostname)) return false;
  const p = origin.port || (origin.protocol === "https:" ? "443" : "80");
  if (port && p === port) return true;
  if (alternatePort && p === alternatePort) return true;
  return false;
}

/**
 * Proxy request bodies must carry an explicit length upstream: a streamed
 * body has no Content-Length and strict parsers answer 411. Bounded bodies are
 * therefore buffered. A body with no declared length (chunked) is buffered
 * under the same ceiling rather than streamed, and the ceiling is enforced
 * while reading so an unbounded client cannot exhaust the desktop process.
 * Returns null when the ceiling is crossed.
 */
async function readBoundedBody(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<ArrayBuffer | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Stream already released by cancel().
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

export function createDesktopHandler(
  options: ServerOptions,
): (req: Request) => Promise<Response> {
  // Mutable: the studio may start after the desktop container, so the origin
  // is re-resolved on a backoff instead of being frozen at boot. Both the
  // configured origin and every re-resolved candidate are validated: loopback
  // only, on the studio port.
  const configuredStudioOrigin = parseStudioOrigin(options.studioOrigin);
  const studioPort = effectivePort(configuredStudioOrigin);
  let studioOrigin = configuredStudioOrigin.origin;
  const desktopOrigin = new URL(
    options.desktopOrigin ?? "http://127.0.0.1:5180",
  );
  const desktopPort = effectivePort(desktopOrigin);
  if (studioOrigin === desktopOrigin.origin) {
    throw new DesktopOriginError(
      "desktop_studio_origin_port_invalid",
      `Studio origin must not target the desktop port: ${studioOrigin}`,
    );
  }
  const allowedPorts = new Set<string>([studioPort]);
  if (options.allowedStudioPorts) {
    for (const candidate of options.allowedStudioPorts) {
      const parsed = Number.parseInt(String(candidate).trim(), 10);
      if (
        Number.isSafeInteger(parsed) &&
        parsed >= 1 &&
        parsed <= 65535 &&
        String(parsed) !== desktopPort
      ) {
        allowedPorts.add(String(parsed));
      }
    }
  }
  const probeAcceleration = options.probeHardwareAcceleration;
  let lastResolveAt = 0;
  let resolutionInFlight: Promise<void> | null = null;
  let originRefusal: DesktopOriginError | null = null;

  const refreshStudioOrigin = (force = false): Promise<void> => {
    const resolver = options.resolveStudioOrigin;
    if (!resolver) return Promise.resolve();
    const now = Date.now();
    if (!force && now - lastResolveAt < ORIGIN_RETRY_BACKOFF_MS) {
      return resolutionInFlight ?? Promise.resolve();
    }
    if (resolutionInFlight) return resolutionInFlight;
    lastResolveAt = now;
    resolutionInFlight = (async () => {
      try {
        let next: string | null | undefined;
        try {
          next = await resolver();
        } catch {
          // Keep the last known origin; readiness stays false.
          return;
        }
        if (!next) return;
        try {
          const parsedNext = parseStudioOrigin(next, allowedPorts);
          if (effectivePort(parsedNext) === desktopPort) {
            throw new DesktopOriginError(
              "desktop_studio_origin_port_invalid",
              `Studio origin must not target the desktop port: ${parsedNext.origin}`,
            );
          }
          studioOrigin = parsedNext.origin;
          originRefusal = null;
        } catch (error) {
          // A non-loopback / wrong-port candidate is refused: never adopt it,
          // and surface the classified refusal on the status surfaces.
          if (error instanceof DesktopOriginError) originRefusal = error;
        }
      } finally {
        resolutionInFlight = null;
      }
    })();
    return resolutionInFlight;
  };

  const jsonResponse = (
    body: unknown,
    status: number,
    originHeader: string | null,
  ): Response => {
    const headers = new Headers({
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    if (originHeader) {
      headers.set("access-control-allow-origin", originHeader);
    }
    return new Response(JSON.stringify(body), { status, headers });
  };

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);

    // Host header verification for DNS rebinding protection. HTTP/1.x always
    // carries Host; a request without one cannot prove it reached loopback and
    // would otherwise skip this guard entirely. HTTP/2 authority is surfaced
    // as the host header by the runtime, but honour an explicit 2.x version
    // where the runtime exposes it.
    const hostHeader = req.headers.get("host");
    if (!hostHeader) {
      const httpVersion = (req as Request & { httpVersion?: string })
        .httpVersion;
      if (httpVersion?.startsWith("2") !== true) {
        return new Response("Missing host header", { status: 403 });
      }
    }
    if (hostHeader) {
      let requestedHost: URL;
      try {
        requestedHost = new URL(`http://${hostHeader}`);
      } catch {
        return new Response("Malformed host header", { status: 400 });
      }
      if (
        requestedHost.username ||
        requestedHost.password ||
        requestedHost.pathname !== "/" ||
        requestedHost.search ||
        requestedHost.hash ||
        !loopbackOriginForPort(requestedHost, desktopPort, url.port)
      ) {
        return new Response("Invalid host header", { status: 403 });
      }
    }

    // Reject cross-site browser requests early (CSRF / DNS-rebinding defense in depth),
    // while allowing top-level document GET navigations (e.g. 1-click browser AEAD
    // pairing handoff opened via window.open from a Showrunner Cubi v2 tab).
    if (req.headers.get("sec-fetch-site") === "cross-site") {
      const isTopLevelDocNav =
        req.method === "GET" &&
        req.headers.get("sec-fetch-mode") === "navigate" &&
        req.headers.get("sec-fetch-dest") === "document" &&
        !url.pathname.startsWith("/api/");
      if (!isTopLevelDocNav) {
        return new Response("Forbidden cross-site request", { status: 403 });
      }
    }

    // Origin header verification for CSRF/cross-origin protection
    const originHeader = req.headers.get("origin");
    if (originHeader) {
      try {
        const originUrl = new URL(originHeader);
        const allowedOrigin = originUrl.origin === studioOrigin ||
          loopbackOriginForPort(originUrl, desktopPort, url.port);
        if (!allowedOrigin) {
          return new Response("Forbidden origin", { status: 403 });
        }
      } catch {
        return new Response("Malformed origin header", { status: 400 });
      }
    }

    // CORS preflight handling
    if (req.method === "OPTIONS") {
      const headers = new Headers({
        "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
        "access-control-allow-headers":
          "content-type, authorization, x-requested-with",
        "access-control-max-age": "86400",
      });
      if (originHeader) {
        headers.set("access-control-allow-origin", originHeader);
      }
      return new Response(null, {
        status: 204,
        headers,
      });
    }

    // 1. Health Probe — capability is proven by the encoder probe, never the
    // platform string. No probe configured means `unknown`, not "enabled".
    if (url.pathname === "/health") {
      let acceleration: HardwareAcceleration = "unknown";
      if (probeAcceleration) {
        try {
          acceleration = await probeAcceleration();
        } catch {
          acceleration = "unknown";
        }
      }
      return jsonResponse(
        {
          ok: true,
          service: DESKTOP_SERVICE_ID,
          platform: Deno.build.os,
          arch: Deno.build.arch,
          hardwareAcceleration: acceleration,
          videotoolbox_accelerated: acceleration === "videotoolbox",
          targetOrigin: studioOrigin,
          ...(originRefusal
            ? {
              originRefusal: {
                errorClass: originRefusal.errorClass,
                message: originRefusal.message,
              },
            }
            : {}),
        },
        200,
        originHeader,
      );
    }

    // 1b. Studio readiness — the launchpad polls this instead of probing its
    // own 200 response, which is what caused the infinite reload loop.
    if (url.pathname === "/__desktop/studio-status") {
      await refreshStudioOrigin();
      const ready = await probeHttpOrigin(studioOrigin, 1200);
      return jsonResponse(
        {
          ok: true,
          service: DESKTOP_SERVICE_ID,
          ready,
          targetOrigin: studioOrigin,
          ...(originRefusal
            ? {
              originRefusal: {
                errorClass: originRefusal.errorClass,
                message: originRefusal.message,
              },
            }
            : {}),
        },
        200,
        originHeader,
      );
    }

    // 2. Protocol Deep-Link Handler (showrunner:// and aimvs://)
    if (url.pathname === "/open" || url.pathname === "/protocol") {
      const rawTarget = url.searchParams.get("url") ||
        url.searchParams.get("uri");
      if (rawTarget) {
        try {
          const parsed = new URL(rawTarget);
          if (
            parsed.protocol === "showrunner:" || parsed.protocol === "aimvs:"
          ) {
            const station = parsed.host || parsed.pathname.replace(/^\//, "");
            const redirectUrl = new URL(studioOrigin);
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
      return Response.redirect(studioOrigin, 302);
    }

    // 2c. Small static icon assets served directly when workspaceRoot is available;
    // larger media/assets (e.g. .mp4/.jpg) proxy through Studio for MIME & 206 range support.
    const directStaticIcons = new Set([
      "/favicon.png",
      "/favicon.svg",
      "/apple-touch-icon.png",
      "/assets/channel-logo.png",
    ]);
    if (options.workspaceRoot && directStaticIcons.has(url.pathname)) {
      try {
        const filePath = join(options.workspaceRoot, "static", url.pathname);
        const fileData = await Deno.readFile(filePath);
        const contentType = url.pathname.endsWith(".svg")
          ? "image/svg+xml"
          : url.pathname.endsWith(".png")
          ? "image/png"
          : "application/octet-stream";
        return new Response(fileData, {
          headers: {
            "content-type": contentType,
            "x-content-type-options": "nosniff",
            "cache-control": "public, max-age=3600",
          },
        });
      } catch {
        // Fall through to proxy or error
      }
    }

    // 3. Reverse Proxy to Media Studio SvelteKit instance
    if (url.pathname.startsWith("//") || url.pathname.includes("\\")) {
      return new Response("Invalid request path", { status: 400 });
    }
    // Pick up a sidecar that started after boot (backoff-gated, never a
    // per-request probe storm).
    await refreshStudioOrigin();
    const originUrl = new URL(studioOrigin);
    const targetUrl = new URL(originUrl.origin);
    targetUrl.pathname = url.pathname;
    targetUrl.search = url.search;
    // A fetch response cannot relay upgraded sockets. Vite's disconnected
    // client otherwise repeatedly reloads the native window after its ping.
    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      const protocol = req.headers.get("sec-websocket-protocol");
      if (
        !isLoopback(originUrl.hostname) ||
        (protocol !== "vite-hmr" && protocol !== "vite-ping")
      ) {
        return new Response("Unsupported desktop socket", { status: 403 });
      }
      targetUrl.protocol = originUrl.protocol === "https:" ? "wss:" : "ws:";
      const upstream = new WebSocket(targetUrl, protocol);
      const { socket, response } = Deno.upgradeWebSocket(req, { protocol });
      const pending: (string | ArrayBuffer)[] = [];
      const send = (destination: WebSocket, data: string | ArrayBuffer) => {
        if (destination.readyState === WebSocket.OPEN) destination.send(data);
      };
      const close = (destination: WebSocket) => {
        if (destination.readyState < WebSocket.CLOSING) destination.close();
      };
      socket.binaryType = upstream.binaryType = "arraybuffer";
      socket.onmessage = (event) => {
        if (upstream.readyState === WebSocket.CONNECTING) {
          pending.push(event.data);
        } else send(upstream, event.data);
      };
      upstream.onopen = () => {
        if (socket.readyState >= WebSocket.CLOSING) close(upstream);
        else for (const data of pending.splice(0)) send(upstream, data);
      };
      upstream.onmessage = (event) => send(socket, event.data);
      socket.onclose = socket.onerror = () => close(upstream);
      upstream.onclose = upstream.onerror = () => close(socket);
      return response;
    }
    const buildProxyResponse = async (target: URL): Promise<Response> => {
      const headers = new Headers(req.headers);
      headers.set("x-forwarded-host", url.host);
      headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
      // The Studio is the origin of record for its own CSRF check. Only rewrite
      // Origin when the incoming request actually presented a verified Origin
      // (and never forge Origin onto `/api/mcp`, which requires Bearer auth).
      if (originHeader && url.pathname !== "/api/mcp") {
        headers.set("origin", originUrl.origin);
      } else {
        headers.delete("origin");
      }
      const referer = headers.get("referer");
      if (referer) {
        try {
          const rewritten = new URL(referer);
          const allowedReferer = rewritten.origin === studioOrigin ||
            loopbackOriginForPort(rewritten, desktopPort, url.port);
          if (allowedReferer) {
            rewritten.protocol = originUrl.protocol;
            rewritten.host = originUrl.host;
            headers.set("referer", rewritten.toString());
          } else {
            headers.delete("referer");
          }
        } catch {
          headers.delete("referer");
        }
      }
      headers.delete("host");
      // Let Fetch negotiate the content codings it can decode. Forwarding a
      // browser-specific list can request codings the proxy does not support.
      headers.delete("accept-encoding");

      // The media intake routes accept streams without Content-Length. Keep
      // the buffer bounded for chunked JSON and strict reference parsers.
      const MAX_BUFFERED_BODY_BYTES = 64 * 1024 * 1024;
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      let body: BodyInit | undefined;
      if (hasBody) {
        const declared = Number(req.headers.get("content-length") ?? "0");
        const streams =
          isStreamingMediaUpload(url.pathname, req) ||
          (Number.isFinite(declared) && declared > MAX_BUFFERED_BODY_BYTES);
        if (streams) {
          body = req.body ?? undefined;
        } else if (req.body) {
          const buffered = await readBoundedBody(req.body, MAX_BUFFERED_BODY_BYTES);
          if (buffered === null) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "desktop_request_body_too_large",
                message:
                  `request body exceeds the ${MAX_BUFFERED_BODY_BYTES} byte proxy buffer; declare content-length for large media uploads`,
              }),
              { status: 413, headers: { "content-type": "application/json" } },
            );
          }
          body = buffered;
          headers.set("content-length", String(buffered.byteLength));
        }
      }
      const proxyReq = new Request(target.toString(), {
        method: req.method,
        headers,
        body,
        redirect: "manual",
        ...(hasBody ? { duplex: "half" } : {}),
      } as RequestInit);

      const proxyRes = await fetch(proxyReq);
      const resHeaders = new Headers(proxyRes.headers);
      const encoding = resHeaders.get("content-encoding")?.trim().toLowerCase();
      // Deno Fetch advertises and transparently decodes gzip/Brotli. Other
      // codings remain wire bytes and must retain their encoding and length.
      if (encoding && /^(gzip|br)$/.test(encoding)) {
        resHeaders.delete("content-encoding");
        resHeaders.delete("content-length");
      }
      const upstreamCsp = resHeaders.get("content-security-policy");
      const hasStrictFrameAncestors = upstreamCsp !== null &&
        /\bframe-ancestors\s+'none'(?:\s*;|\s*$)/iu.test(upstreamCsp);
      if (!hasStrictFrameAncestors) {
        resHeaders.set(
          "content-security-policy",
          "default-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:; frame-ancestors 'self' vscode-webview: http://127.0.0.1:* http://localhost:*; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*",
        );
      }
      if (resHeaders.get("x-frame-options")?.trim().toUpperCase() !== "DENY") {
        resHeaders.set("x-frame-options", "SAMEORIGIN");
      }
      return new Response(proxyRes.body, {
        status: proxyRes.status,
        statusText: proxyRes.statusText,
        headers: resHeaders,
      });
    };

    try {
      return await buildProxyResponse(targetUrl);
    } catch {
      // The sidecar may have started since the last resolution: re-resolve
      // immediately and retry once. Only bodyless requests can be replayed.
      if (req.method === "GET" || req.method === "HEAD") {
        await refreshStudioOrigin(true);
        if (studioOrigin !== originUrl.origin) {
          try {
            const retryUrl = new URL(studioOrigin);
            retryUrl.pathname = url.pathname;
            retryUrl.search = url.search;
            return await buildProxyResponse(retryUrl);
          } catch {
            // Fall through to the launchpad.
          }
        }
      }

      // Fallback: If API call, return structured JSON
      if (url.pathname.startsWith("/api/")) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: "studio_backend_offline",
            targetOrigin: studioOrigin,
            message: "Media Studio backend is offline or starting up.",
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }

      // Branded launchpad. It marks itself as a fallback and reloads ONLY when
      // /__desktop/studio-status reports the upstream studio is actually
      // ready — never on its own 200. Polling backs off and then stays slow.
      return new Response(
        `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="showrunner-launchpad" content="waiting-for-studio" />
  <title>Showrunner Media Studio · Waiting for studio</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #09090b; color: #f4f4f5; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
    .card { background: #121018; border: 1px solid #27272a; border-radius: 16px; padding: 40px; max-width: 520px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.7); }
    .logo { width: 72px; height: 72px; margin: 0 auto 20px; border-radius: 16px; background: linear-gradient(135deg, #ff582d, #8b5cf6); padding: 4px; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 20px rgba(255,88,45,0.3); }
    .logo img { width: 56px; height: 56px; object-fit: contain; }
    h1 { font-size: 1.25rem; font-weight: 700; margin: 0 0 6px; color: #ffffff; letter-spacing: 0.05em; }
    .sub { font-size: 0.75rem; font-weight: 600; color: #ff582d; letter-spacing: 0.1em; text-transform: uppercase; margin-bottom: 24px; }
    p { font-size: 0.88rem; color: #a1a1aa; line-height: 1.6; margin: 8px 0; }
    code { background: #18181b; border: 1px solid #27272a; padding: 3px 8px; border-radius: 6px; color: #38bdf8; font-family: ui-monospace, monospace; font-size: 0.85rem; }
    .status { margin-top: 24px; padding: 12px; border-radius: 8px; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.3); display: flex; align-items: center; justify-content: center; gap: 10px; font-size: 0.82rem; color: #fbbf24; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #fbbf24; animation: pulse 1.4s infinite; }
    @keyframes pulse { 0% { opacity: 0.4; transform: scale(0.9); } 50% { opacity: 1; transform: scale(1.1); } 100% { opacity: 0.4; transform: scale(0.9); } }
    .actions { margin-top: 24px; display: flex; gap: 12px; justify-content: center; }
    .btn { display: inline-flex; align-items: center; gap: 6px; background: #8b5cf6; color: white; padding: 9px 18px; border-radius: 8px; text-decoration: none; font-size: 0.85rem; font-weight: 600; transition: background 0.15s; }
    .btn:hover { background: #7c3aed; }
  </style>
</head>
<body data-showrunner-launchpad="waiting-for-studio">
  <div class="card">
    <div class="logo">
      <img src="/assets/channel-logo.png" alt="Showrunner" onerror="this.style.display='none'" />
    </div>
    <h1>SHOWRUNNER MEDIA STUDIO</h1>
    <div class="sub">Showrunner Media Studio · Desktop Workstation</div>
    <p>Desktop container is active. Waiting for studio at <code>${studioOrigin}</code>.</p>
    <p>Showrunner Media Studio runtime is starting… If this persists, restart the app.</p>
    <div class="status">
      <span class="dot"></span>
      <span id="status-text">Waiting for studio to start...</span>
    </div>
    <div class="actions">
      <a href="javascript:location.reload()" class="btn">↻ Refresh Now</a>
    </div>
  </div>
  <script>
    (function () {
      var SLOW_AFTER = 12;
      var attempts = 0;
      var statusEl = document.getElementById('status-text');
      function setStatus(text) { if (statusEl) statusEl.textContent = text; }
      async function poll() {
        try {
          var res = await fetch('/__desktop/studio-status', { cache: 'no-cache' });
          if (res.ok) {
            var data = await res.json();
            if (data.ready === true) {
              setStatus('Studio is up. Reloading...');
              location.reload();
              return;
            }
            if (data.targetOrigin) {
              setStatus(attempts < SLOW_AFTER
                ? 'Waiting for studio at ' + data.targetOrigin + ' (attempt ' + (attempts + 1) + ')...'
                : 'Still waiting for studio at ' + data.targetOrigin + '. Showrunner Media Studio runtime is starting… If this persists, restart the app.');
            }
          }
        } catch (err) {}
        attempts += 1;
        var delay = attempts < SLOW_AFTER
          ? Math.min(1000 * Math.pow(1.4, attempts), 9000)
          : 15000;
        setTimeout(poll, delay);
      }
      setTimeout(poll, 800);
    })();
  </script>
</body>
</html>`,
        {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "x-showrunner-launchpad": "waiting-for-studio",
          },
        },
      );
    }
  };
}
