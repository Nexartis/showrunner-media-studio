// SPDX-License-Identifier: MIT
import { join } from 'node:path';
import type {} from './src/deno-desktop.d.ts';
import { resolveAllowedStudioPorts, resolveStudioOrigin } from './src/attach.ts';
import {
	planBundledRuntime,
	resolveDesktopDataDir,
	resolveFfmpegPaths,
	startBundledStudio,
	type BundledRuntimeHandle
} from './src/runtime.ts';
import {
	acquireDesktopInstanceLock,
	createDesktopHandler,
	createHardwareAccelerationProbe,
	desktopLockPath,
	focusExistingDesktopWindow,
	probeHardwareAcceleration,
	releaseDesktopInstanceLock,
	updateDesktopInstanceLockPort
} from './src/server.ts';

export const WINDOW_CONFIG = {
	title: 'Showrunner Media Studio',
	width: 1480,
	height: 960
};

export const DESKTOP_SERVE_PORT = 5180;

export function resolveDesktopServePort(raw = Deno.env.get('MEDIA_STUDIO_PORT')): number {
	const parsed = raw ? Number.parseInt(raw.trim(), 10) : NaN;
	return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : DESKTOP_SERVE_PORT;
}

export function isIsolatedDesktopLaunch(
	env: { get(key: string): string | undefined } = Deno.env
): boolean {
	return (
		env.get('MEDIA_STUDIO_ISOLATED_TEST') === '1' ||
		env.get('MEDIA_STUDIO_REQUIRE_FRESH') === '1'
	);
}

async function main(): Promise<void> {
	const servePort = resolveDesktopServePort();
	const isolated = isIsolatedDesktopLaunch();
	const explicitWorkspace = Deno.env.get('CUBICLE_WORKSPACE')?.trim() || '';
	const cwd = Deno.cwd();
	const hasWritableWorkspace = Boolean(explicitWorkspace) || (cwd !== '/' && cwd !== '');
	const workspaceRoot = explicitWorkspace || (hasWritableWorkspace ? cwd : resolveDesktopDataDir());
	const lockPath = explicitWorkspace
		? desktopLockPath(explicitWorkspace)
		: join(resolveDesktopDataDir(), 'media-studio-desktop.lock.json');
	console.log(`[showrunner-desktop] booting desktop container (data/workspace: ${workspaceRoot})`);

	// Single-instance guard: classify before binding so a second launch exits
	// with a clear message instead of an unclassified AddrInUse.
	const ownership = await acquireDesktopInstanceLock({
		lockPath,
		port: servePort,
		checkout: workspaceRoot,
		requireFresh: isolated
	});
	if (ownership.status === 'existing') {
		const holder = ownership.pid === undefined ? '' : ` (pid ${ownership.pid})`;
		console.log(
			`[showrunner-desktop] already running at http://127.0.0.1:${ownership.port}${holder}; focusing the existing window.`
		);
		await focusExistingDesktopWindow();
		return;
	}
	if (ownership.status === 'port_in_use') {
		console.error(
			`[showrunner-desktop] desktop_port_in_use: 127.0.0.1:${ownership.port} is held by a process this launch cannot prove it owns. Close the other instance or free the port.`
		);
		Deno.exit(1);
	}

	let attach = isolated ? null : await resolveStudioOrigin(workspaceRoot);
	if (attach) {
		console.log(
			`[showrunner-desktop] studio origin resolved: ${attach.origin} (online=${attach.ok})`
		);
	}
	let bundled: BundledRuntimeHandle | null = null;
	if (!attach?.ok) {
		try {
			const plan = planBundledRuntime();
			if (!plan) {
				console.log('[showrunner-desktop] bundled_runtime_absent: no StudioRuntime in this bundle');
			} else {
				bundled = await startBundledStudio(plan, undefined, workspaceRoot);
				if (bundled) {
					attach = { ok: true, origin: bundled.origin, isDev: false };
					console.log(`[showrunner-desktop] bundled studio runtime ready at ${attach.origin}`);
				}
			}
		} catch (error) {
			await releaseDesktopInstanceLock(lockPath);
			throw error;
		}
	}
	// Disabled mode has no discovery or waiting-page fallback to an old server.
	if (!attach) {
		await releaseDesktopInstanceLock(lockPath);
		throw new Error('studio_isolation_fresh_runtime_required');
	}

	const resolvedFfmpeg = resolveFfmpegPaths(Deno.build.os);
	const probeAcceleration = createHardwareAccelerationProbe(() =>
		probeHardwareAcceleration(resolvedFfmpeg.ffmpeg)
	);
	const acceleration = await probeAcceleration();
	const accelerationLabel = acceleration === 'videotoolbox'
		? 'Apple VideoToolbox (h264_videotoolbox probe confirmed)'
		: acceleration === 'nvenc'
		? 'NVIDIA NVENC (h264_nvenc probe confirmed)'
		: acceleration === 'vaapi'
		? 'Linux VA-API (h264_vaapi probe confirmed)'
		: acceleration === 'software'
		? 'software (CPU libx264)'
		: 'unknown (ffmpeg encoder probe unavailable)';

	const pinnedSinglePort = Boolean(Deno.env.get('MEDIA_STUDIO_ORIGIN')?.trim() || bundled);
	const allowedStudioPorts = pinnedSinglePort
		? undefined
		: await resolveAllowedStudioPorts(workspaceRoot);

	const handler = createDesktopHandler({
		studioOrigin: attach.origin,
		desktopOrigin: `http://127.0.0.1:${servePort}`,
		workspaceRoot,
		allowedStudioPorts,
		probeHardwareAcceleration: probeAcceleration,
		resolveStudioOrigin: async () =>
			bundled?.origin ?? (await resolveStudioOrigin(workspaceRoot)).origin
	});

	const controller = new AbortController();
	let server: Deno.HttpServer;
	try {
		server = Deno.serve(
			{
				port: servePort,
				hostname: '127.0.0.1',
				signal: controller.signal
			},
			handler
		);
	} catch (error) {
		bundled?.stop();
		if (bundled) {
			await Promise.race([
				bundled.exited.catch(() => null),
				new Promise((resolve) => setTimeout(resolve, 3000))
			]);
		}
		await releaseDesktopInstanceLock(lockPath);
		const code = (error as { code?: string } | null)?.code;
		console.error(
			`[showrunner-desktop] desktop_port_in_use: cannot bind 127.0.0.1:${servePort}${code ? ` (${code})` : ''}.`
		);
		Deno.exit(1);
	}
	const activePort = (server.addr as Deno.NetAddr).port;
	const runtimeOrigin = bundled?.origin ?? attach.origin.replace(/\/+$/u, '');
	const runtimePort = (() => {
		try {
			const parsed = new URL(runtimeOrigin);
			return parsed.port ? Number.parseInt(parsed.port, 10) : undefined;
		} catch {
			return undefined;
		}
	})();
	const tokenPath = bundled ? join(bundled.dataDir, 'agent-os-token') : undefined;
	await updateDesktopInstanceLockPort(lockPath, activePort, Deno.pid, {
		...(runtimePort ? { runtimePort } : {}),
		runtimeOrigin,
		mcpUrl: `${runtimeOrigin}/api/mcp`,
		...(tokenPath ? { tokenPath } : {})
	});

	const appUrl = `http://127.0.0.1:${activePort}/`;
	console.log(`[showrunner-desktop] local gateway ready at ${appUrl}`);
	console.log(`[showrunner-desktop] hardware acceleration: ${accelerationLabel}`);

	let shuttingDown = false;
	let win: Deno.BrowserWindow | null = null;
	const shutdown = async (signal: string): Promise<void> => {
		if (shuttingDown) return;
		shuttingDown = true;
		console.log(`[showrunner-desktop] received ${signal}; shutting down`);
		try {
			win?.close();
		} catch {
			// Window already closed.
		}
		try {
			controller.abort();
		} catch {
			// Already aborted.
		}
		try {
			await server.shutdown();
		} catch {
			// Server already stopped.
		}
		bundled?.stop();
		if (bundled) {
			await Promise.race([
				bundled.exited.catch(() => null),
				new Promise((resolve) => setTimeout(resolve, 3500))
			]);
		}
		await releaseDesktopInstanceLock(lockPath);
		Deno.exit(0);
	};

	for (const signal of ['SIGINT', 'SIGTERM'] as const) {
		try {
			Deno.addSignalListener(signal, () => {
				void shutdown(signal);
			});
		} catch {
			// Signal unsupported on this platform (e.g. SIGTERM on Windows).
		}
	}

	// Adopt implicit window when running under `deno desktop`
	if (typeof Deno.BrowserWindow === 'function') {
		win = new Deno.BrowserWindow({ ...WINDOW_CONFIG });
		const onWindowClose = () => {
			void shutdown('window_close');
		};
		if (typeof win.addEventListener === 'function') {
			win.addEventListener('close', onWindowClose);
		}
		if (typeof win.on === 'function') {
			win.on('close', onWindowClose);
		}
		if ('onclose' in win && win.onclose == null) {
			win.onclose = onWindowClose;
		}
		let targetUrl = appUrl;
		const protocolArg = Deno.args.find(
			(arg) => arg.startsWith('showrunner://') || arg.startsWith('aimvs://')
		);
		if (protocolArg) {
			targetUrl = `http://127.0.0.1:${activePort}/open?url=${encodeURIComponent(protocolArg)}`;
		}
		await win.navigate(targetUrl);
		console.log(`[showrunner-desktop] native desktop window created and navigated to ${targetUrl}`);
	} else {
		console.log(
			`[showrunner-desktop] running in headless serve mode (open ${appUrl} in browser or launch with 'deno task dev')`
		);
	}

	if (bundled) {
		void bundled.exited.then(async (code) => {
			if (shuttingDown) return;
			console.error(
				`[showrunner-desktop] bundled_runtime_exited: StudioRuntime exited unexpectedly (code=${code ?? 'unknown'})`
			);
			shuttingDown = true;
			try {
				win?.close();
			} catch {
				// Window already closed.
			}
			try {
				controller.abort();
			} catch {
				// Already aborted.
			}
			try {
				await server.shutdown();
			} catch {
				// Already stopped.
			}
			await releaseDesktopInstanceLock(lockPath);
			Deno.exit(1);
		});
	}

	try {
		await server.finished;
	} finally {
		shuttingDown = true;
		bundled?.stop();
		if (bundled) {
			await Promise.race([
				bundled.exited.catch(() => null),
				new Promise((resolve) => setTimeout(resolve, 3500))
			]);
		}
		await releaseDesktopInstanceLock(lockPath);
	}
}

if (import.meta.main) {
	await main();
}
