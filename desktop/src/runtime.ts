// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// The bundled Studio runtime: the self-contained Node server that ships inside
// Showrunner Media Studio on macOS (`Contents/Resources/StudioRuntime`) and
// Linux / Omarchy (`<install>/StudioRuntime` or `/opt/showrunner-mediastudio/StudioRuntime`).
// The desktop shell starts it when no local Studio is already reachable, so the
// app works standalone on machines that have never run pnpm.
//
// Nothing here invents a studio: it either finds the shipped runtime or reports
// `bundled_runtime_absent` and the launchpad keeps its honest "waiting" face.
import { dirname, join, posix } from "node:path";
import { parseWorkingStorage, workingStorageEnv, WORKING_STORAGE_FILE } from "../../src/lib/server/working-storage-plan.ts";
import { probeHttpOrigin, requireFreshStudio } from "./attach.ts";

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

export function isIsolatedRuntimeLaunch(
	env: { get(key: string): string | undefined } = Deno.env
): boolean {
	return (
		env.get("MEDIA_STUDIO_ISOLATED_TEST") === "1" ||
		env.get("MEDIA_STUDIO_REQUIRE_FRESH") === "1"
	);
}

export function resolveRuntimeFontDir(
	runtimeRoot: string,
	pathExists: (path: string) => boolean = exists
): string {
	const clientFonts = join(runtimeRoot, "build", "client", "fonts");
	return pathExists(clientFonts) ? clientFonts : join(runtimeRoot, "static", "fonts");
}

export function resolveNodeCompileCacheDir(
	dataDir: string,
	env: { get(key: string): string | undefined } = Deno.env
): string {
	const explicit = env.get("NODE_COMPILE_CACHE")?.trim();
	if (explicit) {
		const normalized = posix.normalize(explicit.replaceAll("\\", "/"));
		if (normalized !== "/tmp" && !normalized.startsWith("/tmp/")) {
			return explicit;
		}
	}
	return join(dataDir, "cache", "node-compile-cache");
}

export function resolveDesktopDataDir(
	os: string = Deno.build.os,
	env: { get(key: string): string | undefined } = Deno.env
): string {
	const explicitDataDir = env.get("MEDIA_STUDIO_DATA_DIR")?.trim();
	if (explicitDataDir) return explicitDataDir;
	const home = env.get("HOME") ?? env.get("USERPROFILE") ?? Deno.cwd();
	if (os === "darwin") {
		return join(home, "Library", "Application Support", "Showrunner Media Studio");
	}
	if (os === "linux") {
		const xdgData = env.get("XDG_DATA_HOME")?.trim();
		const base = xdgData && xdgData.length > 0 ? xdgData : join(home, ".local", "share");
		return join(base, "showrunner-mediastudio", "data");
	}
	const localAppData = env.get("LOCALAPPDATA")?.trim();
	return join(localAppData || home, "Showrunner Media Studio");
}

export function resolveFfmpegPaths(os: string): { ffmpeg: string; ffprobe: string; extraPathDirs: string[] } {
	const envFfmpeg = Deno.env.get("MEDIA_STUDIO_FFMPEG_PATH")?.trim();
	const envFfprobe = Deno.env.get("MEDIA_STUDIO_FFPROBE_PATH")?.trim();
	if (os === "darwin") {
		const extraPathDirs = [
			"/opt/homebrew/opt/ffmpeg-full/bin",
			"/opt/homebrew/bin",
			"/usr/local/opt/ffmpeg-full/bin",
			"/usr/local/bin"
		];
		const ffmpegCandidates = [
			"/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg",
			"/usr/local/opt/ffmpeg-full/bin/ffmpeg",
			"/opt/homebrew/bin/ffmpeg",
			"/usr/local/bin/ffmpeg"
		];
		const ffprobeCandidates = [
			"/opt/homebrew/opt/ffmpeg-full/bin/ffprobe",
			"/usr/local/opt/ffmpeg-full/bin/ffprobe",
			"/opt/homebrew/bin/ffprobe",
			"/usr/local/bin/ffprobe"
		];
		return {
			ffmpeg: envFfmpeg || ffmpegCandidates.find(exists) || "ffmpeg",
			ffprobe: envFfprobe || ffprobeCandidates.find(exists) || "ffprobe",
			extraPathDirs
		};
	}
	if (os === "linux") {
		const extraPathDirs = ["/usr/local/bin", "/usr/bin", "/bin"];
		return {
			ffmpeg: envFfmpeg || (exists("/usr/bin/ffmpeg") ? "/usr/bin/ffmpeg" : "ffmpeg"),
			ffprobe: envFfprobe || (exists("/usr/bin/ffprobe") ? "/usr/bin/ffprobe" : "ffprobe"),
			extraPathDirs
		};
	}
	return {
		ffmpeg: envFfmpeg || "ffmpeg",
		ffprobe: envFfprobe || "ffprobe",
		extraPathDirs: []
	};
}

/**
 * Resolve the bundled StudioRuntime relative to the running executable, never
 * relative to cwd: a Finder / Wayland / Hyprland launch may have cwd `/` or
 * `$HOME`, and a developer's checkout must not be mistaken for shipped bytes.
 *
 * Supported layouts:
 * - macOS `.app`: `<App>.app/Contents/MacOS/<bin>` -> `../Resources/StudioRuntime`
 * - Linux / Omarchy portable tarball or `/opt`: `<root>/bin/<bin>` -> `<root>/bin/StudioRuntime` or `<root>/StudioRuntime`
 * - Linux FHS / Arch PKGBUILD: `/usr/bin/<bin>` -> `/usr/lib/showrunner-mediastudio/StudioRuntime`
 */
export function planBundledRuntime(
	execPath: string = Deno.execPath(),
	os: string = Deno.build.os
): BundledRuntimePlan | null {
	const execDir = dirname(execPath);
	const parentDir = dirname(execDir);
	const nodeBinName = os === "windows" ? "node.exe" : "node";

	const explicitRoot = Deno.env.get("MEDIA_STUDIO_RUNTIME_ROOT")?.trim();
	const candidateRoots = [
		...(explicitRoot ? [explicitRoot] : []),
		// macOS .app bundle: Contents/MacOS/<bin> -> Contents/Resources/StudioRuntime
		join(parentDir, "Resources", RUNTIME_DIR_NAME),
		// Portable Linux / Omarchy layout: <dir>/<bin> + <dir>/StudioRuntime
		join(execDir, RUNTIME_DIR_NAME),
		// Tarball / /opt layout: <root>/bin/<bin> + <root>/StudioRuntime
		join(parentDir, RUNTIME_DIR_NAME),
		// Arch / Omarchy PKGBUILD / FHS layout: /usr/bin/<bin> + /usr/lib/showrunner-mediastudio/StudioRuntime
		join(parentDir, "lib", "showrunner-mediastudio", RUNTIME_DIR_NAME),
		join(parentDir, "share", "showrunner-mediastudio", RUNTIME_DIR_NAME)
	];

	for (const runtimeRoot of candidateRoots) {
		const nodePath = join(runtimeRoot, nodeBinName);
		const entryPath = join(runtimeRoot, "build", "index.js");
		if (exists(nodePath) && exists(entryPath)) {
			return {
				runtimeRoot,
				nodePath,
				entryPath,
				dataDir: resolveDesktopDataDir(os),
				port: BUNDLED_STUDIO_PORT
			};
		}
	}
	return null;
}

export interface BundledRuntimeHandle {
	origin: string;
	port: number;
	dataDir: string;
	exited: Promise<number | null>;
	stop(): void;
}

export function buildBundledRuntimeEnv(options: {
	plan: BundledRuntimePlan;
	origin: string;
	os?: string;
	env?: { get(key: string): string | undefined };
	ffmpeg?: { ffmpeg: string; ffprobe: string; extraPathDirs: string[] };
	launchNonce?: string;
	workingEnv?: Record<string, string> | null;
	pathExists?: (path: string) => boolean;
}): Record<string, string> {
	const {
		plan,
		origin,
		os = Deno.build.os,
		env = Deno.env,
		ffmpeg = resolveFfmpegPaths(os),
		launchNonce,
		workingEnv = null,
		pathExists = exists
	} = options;
	const intakeDir = join(plan.dataDir, "intake");
	const artifactsDir = join(plan.dataDir, "artifacts");
	const modelsDir = join(plan.dataDir, "models");
	const runtimeTmpDir = join(plan.dataDir, "tmp");

	const basePath = env.get("PATH") ?? "/usr/bin:/bin:/usr/sbin:/sbin";
	const pathSep = os === "windows" ? ";" : ":";
	const runtimePath = [...ffmpeg.extraPathDirs, ...basePath.split(pathSep)]
		.filter((part, index, all) => part && all.indexOf(part) === index)
		.join(pathSep);

	const optionalEnv: Record<string, string> = {};
	for (const key of [
		"SHOWRUNNER_BASE_URL",
		"SHOWRUNNER_ALLOWED_ORIGINS",
		"SHOWRUNNER_STORAGE_STATE",
		"SHOWRUNNER_COOKIE_HEADER",
		"MEDIA_STUDIO_DISABLE_AUTOPILOT",
		"MEDIA_STUDIO_DATA_DIR",
		"MEDIA_STUDIO_INTAKE_ROOT",
		"MEDIA_STUDIO_ARTIFACT_ROOT",
		"MEDIA_STUDIO_SOURCE_ROOTS_JSON",
		"MEDIA_STUDIO_CURATION_ROOTS_JSON",
		"MEDIA_STUDIO_INCOMING_ROOT",
		"MEDIA_STUDIO_VAAPI_DEVICE",
		"LIBVA_DRIVER_NAME",
		"LIBVA_DRIVERS_PATH",
		"DJ_SETS_VIDEO_ENCODER",
		"MEDIA_STUDIO_FFMPEG_THREADS",
		"MEDIA_STUDIO_ONNX_THREADS",
		"MEDIA_STUDIO_SHARP_CONCURRENCY",
		"DJ_SETS_OUT",
		"MEDIA_STUDIO_REPO_ROOT"
	]) {
		const value = env.get(key);
		if (value) optionalEnv[key] = value;
	}
	if (launchNonce) {
		optionalEnv.MEDIA_STUDIO_DISABLE_AUTOPILOT ??= "1";
		optionalEnv.MEDIA_STUDIO_SIDECAR_NONCE = launchNonce;
	}
	const optionalKeys = [
		"BODY_SIZE_LIMIT",
		"TMPDIR",
		"LANG",
		"LC_ALL",
		"TZ",
		"USER",
		"HTTP_PROXY",
		"HTTPS_PROXY",
		"NO_PROXY",
		"SSL_CERT_FILE",
		"GEMINI_API_KEY",
		"GOOGLE_API_KEY",
		"OPENROUTER_API_KEY",
		"EXA_API_KEY",
		"SIGNAL_RESEARCH_URL"
	];
	for (const key of optionalKeys) {
		const val = env.get(key);
		if (val && !(key in optionalEnv)) optionalEnv[key] = val;
	}

	const linuxEnv: Record<string, string> = {};
	if (os === "linux") {
		const rawTmpDir = optionalEnv.TMPDIR?.trim();
		if (!rawTmpDir || rawTmpDir === "/tmp" || rawTmpDir === "/tmp/") {
			linuxEnv.TMPDIR = runtimeTmpDir;
			delete optionalEnv.TMPDIR;
		}
		linuxEnv.MALLOC_ARENA_MAX = env.get("MALLOC_ARENA_MAX")?.trim() || "2";
	}

	const effectiveIntake = optionalEnv.MEDIA_STUDIO_INTAKE_ROOT || intakeDir;
	const effectiveArtifacts = optionalEnv.MEDIA_STUDIO_ARTIFACT_ROOT || artifactsDir;
	const nodeCompileCacheDir = resolveNodeCompileCacheDir(plan.dataDir, env);

	return {
		HOME: env.get("HOME") ?? plan.dataDir,
		PATH: runtimePath,
		PORT: String(plan.port),
		HOST: "127.0.0.1",
		ORIGIN: origin,
		ENVIRONMENT: "local",
		MEDIA_STUDIO_RUNTIME: "local",
		MEDIA_STUDIO_DESKTOP_RUNTIME: "1",
		MEDIA_STUDIO_TENANT_REF: env.get("MEDIA_STUDIO_TENANT_REF") ?? "local-showrunner",
		MEDIA_STUDIO_RUNTIME_ROOT: plan.runtimeRoot,
		MEDIA_STUDIO_DATA_DIR: plan.dataDir,
		MEDIA_STUDIO_STORAGE_CONFIG_PATH: join(plan.dataDir, "storage-locations.json"),
		MEDIA_STUDIO_DB_PATH: join(plan.dataDir, "control-plane.db"),
		MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH: join(plan.dataDir, "showrunner-connection.json"),
		MEDIA_STUDIO_INTAKE_ROOT: effectiveIntake,
		MEDIA_STUDIO_INCOMING_ROOT: effectiveIntake,
		MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([effectiveIntake, effectiveArtifacts]),
		MEDIA_STUDIO_CURATION_ROOTS_JSON: JSON.stringify([effectiveIntake]),
		MEDIA_STUDIO_BRANDING_DB_PATH: join(plan.dataDir, "branding-reviews.db"),
		MEDIA_STUDIO_BRANDING_JOBS_ROOT: join(plan.dataDir, "branding-jobs"),
		MEDIA_STUDIO_BRANDING_HASH_CACHE: join(plan.dataDir, "branding-hashes.json"),
		MEDIA_STUDIO_ARTIFACT_ROOT: effectiveArtifacts,
		MEDIA_STUDIO_SAFETY_MODEL_DIR: modelsDir,
		MEDIA_STUDIO_ONNX_MODEL_DIR: join(modelsDir, "onnx"),
		MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD: env.get("MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD") ?? "1",
		MEDIA_STUDIO_FONT_DIR: resolveRuntimeFontDir(plan.runtimeRoot, pathExists),
		MEDIA_STUDIO_FFMPEG_PATH: ffmpeg.ffmpeg,
		MEDIA_STUDIO_FFPROBE_PATH: ffmpeg.ffprobe,
		NODE_COMPILE_CACHE: nodeCompileCacheDir,
		...linuxEnv,
		...optionalEnv,
		...workingEnv
	};
}

/**
 * Start the shipped runtime and wait for its health endpoint. Returns null when
 * there is no runtime in the bundle or it fails to become healthy — the caller
 * then keeps the launchpad, never a fabricated "ready".
 */
export async function startBundledStudio(
	plan: BundledRuntimePlan,
	timeoutMs = 45_000,
	workspaceRoot?: string
): Promise<BundledRuntimeHandle | null> {
	const origin = `http://127.0.0.1:${plan.port}`;
	const isolated = isIsolatedRuntimeLaunch();
	const launchNonce = isolated ? crypto.randomUUID() : undefined;
	if (isolated) {
		await requireFreshStudio(origin, workspaceRoot);
	} else if (await probeHttpOrigin(origin, 1000)) {
		// Something already answers on the runtime port; attach to it, never spawn
		// a second server on the same port. Poll health lightly so a crashed
		// external runtime still unwinds the desktop gateway lock cleanly.
		let stopped = false;
		let resolveExited!: (code: number | null) => void;
		const exited = new Promise<number | null>((resolve) => {
			resolveExited = resolve;
		});
		let consecutiveFailures = 0;
		const healthTimer = setInterval(() => {
			if (stopped) return;
			void probeHttpOrigin(origin, 3000).then((healthy) => {
				if (stopped) return;
				if (healthy) {
					consecutiveFailures = 0;
					return;
				}
				consecutiveFailures += 1;
				if (consecutiveFailures >= 5) {
					stopped = true;
					clearInterval(healthTimer);
					resolveExited(1);
				}
			});
		}, 5000);
		return {
			origin,
			port: plan.port,
			dataDir: plan.dataDir,
			exited,
			stop: () => {
				stopped = true;
				clearInterval(healthTimer);
			}
		};
	}
	const intakeDir = join(plan.dataDir, "intake");
	const artifactsDir = join(plan.dataDir, "artifacts");
	const modelsDir = join(plan.dataDir, "models");
	const runtimeTmpDir = join(plan.dataDir, "tmp");
	const nodeCompileCacheDir = resolveNodeCompileCacheDir(plan.dataDir, Deno.env);
	let workingEnv: Record<string, string> | null = null;
	try {
		const raw = Deno.readTextFileSync(join(plan.dataDir, WORKING_STORAGE_FILE));
		workingEnv = workingStorageEnv(plan.dataDir, parseWorkingStorage(raw));
	} catch (error) {
		// Only a workstation without a preference may default to its internal disk.
		if (!(error instanceof Deno.errors.NotFound)) throw error;
	}
	try {
		Deno.mkdirSync(plan.dataDir, { recursive: true, mode: 0o700 });
		if (Deno.build.os !== "windows" && typeof Deno.chmodSync === "function") {
			try {
				Deno.chmodSync(plan.dataDir, 0o700);
			} catch {
				// Best-effort tighten on platforms/filesystems supporting POSIX modes.
			}
		}
		if (!workingEnv) {
			Deno.mkdirSync(intakeDir, { recursive: true });
			Deno.mkdirSync(artifactsDir, { recursive: true });
		}
		Deno.mkdirSync(modelsDir, { recursive: true });
		Deno.mkdirSync(nodeCompileCacheDir, { recursive: true, mode: 0o700 });
		if (Deno.build.os === "linux") {
			Deno.mkdirSync(runtimeTmpDir, { recursive: true, mode: 0o700 });
			if (typeof Deno.chmodSync === "function") {
				try {
					Deno.chmodSync(runtimeTmpDir, 0o700);
				} catch {
					// Best-effort tighten on POSIX filesystems.
				}
			}
		}
	} catch (error) {
		console.error(
			`[showrunner-desktop] bundled_runtime_dir_init_failed: ${error instanceof Error ? error.message : String(error)}`
		);
		return null;
	}
	const childEnv = buildBundledRuntimeEnv({
		plan,
		origin,
		os: Deno.build.os,
		env: Deno.env,
		launchNonce,
		workingEnv
	});

	let child: Deno.ChildProcess;
	try {
		child = new Deno.Command(plan.nodePath, {
			args: [plan.entryPath],
			cwd: plan.dataDir,
			env: childEnv,
			stdout: "inherit",
			stderr: "inherit"
		}).spawn();
	} catch (error) {
		console.error(
			`[showrunner-desktop] bundled_runtime_spawn_failed: ${error instanceof Error ? error.message : String(error)}`
		);
		return null;
	}

	const exitState: { status: Deno.CommandStatus | null } = { status: null };
	const exitPromise = child.status
		.then((status) => {
			exitState.status = status;
			return status;
		})
		.catch(() => {
			const fallback: Deno.CommandStatus = { success: false, code: 1, signal: null };
			exitState.status = fallback;
			return fallback;
		});

	let killTimer: ReturnType<typeof setTimeout> | undefined;
	let terminationPromise: Promise<void> | null = null;
	const terminateChild = (graceMs = 2500): Promise<void> => {
		if (terminationPromise) return terminationPromise;
		if (exitState.status) {
			terminationPromise = Promise.resolve();
			return terminationPromise;
		}
		try {
			child.kill("SIGTERM");
		} catch {
			terminationPromise = Promise.resolve();
			return terminationPromise;
		}
		terminationPromise = new Promise<void>((resolve) => {
			const settle = () => {
				if (killTimer !== undefined) {
					clearTimeout(killTimer);
					killTimer = undefined;
				}
				resolve();
			};
			void exitPromise.then(settle, settle);
			killTimer = setTimeout(() => {
				killTimer = undefined;
				if (!exitState.status) {
					try {
						child.kill("SIGKILL");
					} catch {
						// Already exited.
					}
				}
				resolve();
			}, graceMs);
		});
		return terminationPromise;
	};

	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (exitState.status) {
			console.error(
				`[showrunner-desktop] bundled_runtime_exited_early: code=${exitState.status.code} signal=${exitState.status.signal ?? "none"}`
			);
			return null;
		}
		if (await probeHttpOrigin(origin, 1000, launchNonce)) {
			return {
				origin,
				port: plan.port,
				dataDir: plan.dataDir,
				exited: exitPromise.then((s) => (s ? (s.success ? 0 : s.code ?? 1) : null)).catch(() => null),
				stop() {
					void terminateChild(2500);
				}
			};
		}
		await new Promise((resolve) => setTimeout(resolve, 400));
	}
	await terminateChild(Math.min(2500, Math.max(50, timeoutMs)));
	console.error(`[showrunner-desktop] bundled_runtime_unhealthy: no /api/health within ${timeoutMs}ms`);
	return null;
}
