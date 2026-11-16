// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// The bundled Studio runtime: the self-contained Node server that ships inside
// Showrunner-MediaStudio.app (Contents/Resources/StudioRuntime). The desktop
// shell starts it when no local Studio is already reachable, so the app works on
// a Mac that has never run pnpm.
//
// Nothing here invents a studio: it either finds the shipped runtime or reports
// `bundled_runtime_absent` and the launchpad keeps its honest "waiting" face.
import { dirname, join } from "node:path";

export const BUNDLED_STUDIO_PORT = 5191;
const RUNTIME_DIR_NAME = "StudioRuntime";

export interface BundledRuntimePlan {
	runtimeRoot: string;
	nodePath: string;
	entryPath: string;
	dataDir: string;
	port: number;
}

function exists(path: string): boolean {
	try {
		Deno.statSync(path);
		return true;
	} catch {
		return false;
	}
}

/**
 * Resolve the runtime relative to the running executable, never relative to the
 * cwd: a Finder launch has cwd `/`, and a developer's checkout must not be
 * mistaken for the shipped bytes. `Deno.execPath()` inside the bundle is
 * `<App>.app/Contents/MacOS/laufey_webview`.
 */
export function planBundledRuntime(execPath: string = Deno.execPath()): BundledRuntimePlan | null {
	const contents = dirname(dirname(execPath));
	const runtimeRoot = join(contents, "Resources", RUNTIME_DIR_NAME);
	const nodePath = join(runtimeRoot, "node");
	const entryPath = join(runtimeRoot, "build", "index.js");
	if (!exists(nodePath) || !exists(entryPath)) return null;
	const home = Deno.env.get("HOME") ?? Deno.cwd();
	return {
		runtimeRoot,
		nodePath,
		entryPath,
		dataDir: join(home, "Library", "Application Support", "Showrunner Media Studio"),
		port: BUNDLED_STUDIO_PORT
	};
}

export interface BundledRuntimeHandle {
	origin: string;
	stop(): void;
}

async function probe(origin: string, timeoutMs = 1000): Promise<boolean> {
	try {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const res = await fetch(`${origin}/api/health`, { signal: controller.signal });
		clearTimeout(timer);
		return res.ok;
	} catch {
		return false;
	}
}

/**
 * Start the shipped runtime and wait for its health endpoint. Returns null when
 * there is no runtime in the bundle or it fails to become healthy — the caller
 * then keeps the launchpad, never a fabricated "ready".
 */
export async function startBundledStudio(
	plan: BundledRuntimePlan,
	timeoutMs = 45_000
): Promise<BundledRuntimeHandle | null> {
	const origin = `http://127.0.0.1:${plan.port}`;
	if (await probe(origin)) {
		// Something already answers on the runtime port; attach to it, never spawn
		// a second server on the same port.
		return { origin, stop: () => {} };
	}
	try {
		Deno.mkdirSync(plan.dataDir, { recursive: true });
	} catch {
		return null;
	}
	let child: Deno.ChildProcess;
	try {
		child = new Deno.Command(plan.nodePath, {
			args: [plan.entryPath],
			cwd: plan.dataDir,
			env: {
				HOME: Deno.env.get("HOME") ?? plan.dataDir,
				PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin:/usr/sbin:/sbin",
				PORT: String(plan.port),
				HOST: "127.0.0.1",
				ORIGIN: origin,
				ENVIRONMENT: "local",
				MEDIA_STUDIO_RUNTIME: "local",
				MEDIA_STUDIO_DESKTOP_RUNTIME: "1",
				MEDIA_STUDIO_DB_PATH: join(plan.dataDir, "control-plane.db"),
				MEDIA_STUDIO_ARTIFACT_ROOT: join(plan.dataDir, "artifacts"),
				MEDIA_STUDIO_FONT_DIR: join(plan.runtimeRoot, "static", "fonts"),
				MEDIA_STUDIO_FFMPEG_PATH: Deno.env.get("MEDIA_STUDIO_FFMPEG_PATH") ?? "/opt/homebrew/bin/ffmpeg",
				MEDIA_STUDIO_FFPROBE_PATH: Deno.env.get("MEDIA_STUDIO_FFPROBE_PATH") ?? "/opt/homebrew/bin/ffprobe"
			},
			stdout: "inherit",
			stderr: "inherit"
		}).spawn();
	} catch (error) {
		console.error(
			`[showrunner-desktop] bundled_runtime_spawn_failed: ${error instanceof Error ? error.message : String(error)}`
		);
		return null;
	}

	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (await probe(origin)) {
			return {
				origin,
				stop() {
					try {
						child.kill("SIGTERM");
					} catch {
						// Already exited.
					}
				}
			};
		}
		await new Promise((resolve) => setTimeout(resolve, 400));
	}
	try {
		child.kill("SIGTERM");
	} catch {
		// Already exited.
	}
	console.error(`[showrunner-desktop] bundled_runtime_unhealthy: no /api/health within ${timeoutMs}ms`);
	return null;
}
