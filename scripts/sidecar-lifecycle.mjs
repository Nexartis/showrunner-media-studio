// SPDX-License-Identifier: MIT
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const statePath = path.resolve(
	process.env.MEDIA_STUDIO_SIDECAR_STATE_PATH ?? path.join(root, '.sidecar', 'state.json')
);
const stateDir = path.dirname(statePath);
const logPath = path.resolve(
	process.env.MEDIA_STUDIO_SIDECAR_LOG_PATH ?? path.join(stateDir, 'sidecar.log')
);
const host = process.env.MEDIA_STUDIO_HOST ?? '127.0.0.1';
const port = Number(process.env.MEDIA_STUDIO_PORT ?? 5176);
const startupProbeAttempts = Number(process.env.MEDIA_STUDIO_STARTUP_PROBE_ATTEMPTS ?? 40);
const healthUrl = `http://${host}:${port}/api/health`;
const service = 'musicvideoshow-media-studio';
const isolated =
	process.env.MEDIA_STUDIO_ISOLATED_TEST === '1' ||
	process.env.MEDIA_STUDIO_REQUIRE_FRESH === '1';

if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
	throw new Error('sidecar_port_invalid');
if (
	!Number.isSafeInteger(startupProbeAttempts) ||
	startupProbeAttempts < 1 ||
	startupProbeAttempts > 120
)
	throw new Error('sidecar_startup_probe_attempts_invalid');

async function readState() {
	try {
		return JSON.parse(await readFile(statePath, 'utf8'));
	} catch {
		return null;
	}
}

function portOpen(requireVacancy = false) {
	return new Promise((resolve) => {
		const socket = net.createConnection({ host, port });
		socket.setTimeout(400);
		socket.once('connect', () => {
			socket.destroy();
			resolve(true);
		});
		socket.once('timeout', () => {
			socket.destroy();
			resolve(requireVacancy);
		});
		socket.once('error', (error) => resolve(requireVacancy && error.code !== 'ECONNREFUSED'));
	});
}

async function probe(nonce) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 800);
	try {
		const response = await fetch(healthUrl, {
			headers: nonce ? { 'x-sidecar-nonce': nonce } : {},
			redirect: 'error',
			signal: controller.signal
		});
		if (!response.ok) return null;
		const body = await response.json();
		return body?.data?.service === service ? body.data : null;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

async function waitForOwned(nonce, attempts = 40) {
	for (let i = 0; i < attempts; i += 1) {
		const health = await probe(nonce);
		if (health?.ownership === 'confirmed') return health;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	return null;
}

function pidAlive(pid) {
	if (!Number.isSafeInteger(pid) || pid < 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error?.code === 'EPERM';
	}
}

async function waitForStopped(pid, attempts = 40) {
	for (let i = 0; i < attempts; i += 1) {
		if (!pidAlive(pid) && !(await portOpen())) return true;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	return false;
}

async function terminateOwnedProcess(pid) {
	if (!Number.isSafeInteger(pid) || pid < 1) return true;
	for (const signal of ['SIGTERM', 'SIGKILL']) {
		try {
			process.kill(-pid, signal);
		} catch (error) {
			if (error?.code !== 'ESRCH') throw error;
		}
		if (await waitForStopped(pid, signal === 'SIGTERM' ? 20 : 8)) return true;
	}
	return false;
}

async function start() {
	if (isolated && !['localhost', '127.0.0.1'].includes(host)) {
		throw new Error('sidecar_isolation_loopback_required');
	}
	for (const executable of [
		process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
		process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe'
	]) {
		const probe = spawnSync(executable, ['-version'], { stdio: 'ignore' });
		if (probe.status !== 0) {
			throw new Error(
				`local_media_dependency_missing:${executable}. Install ffmpeg with ffprobe or configure MEDIA_STUDIO_FFMPEG_PATH and MEDIA_STUDIO_FFPROBE_PATH.`
			);
		}
	}
	await mkdir(stateDir, { recursive: true, mode: 0o700 });
	const existing = isolated ? null : await readState();
	if (existing) {
		const health = await probe(existing.nonce);
		if (health?.ownership === 'confirmed' && existing.checkout === root) {
			console.log(`Media Studio sidecar already running at ${healthUrl} (pid ${existing.pid}).`);
			return;
		}
	}
	if (await portOpen(isolated))
		throw new Error(
			`Refusing to start: ${host}:${port} is occupied by a process this checkout cannot prove it owns.`
		);

	const nonce = randomUUID();
	if (isolated) {
		// Never reuse, stop or overwrite an existing sidecar, even a malformed
		// record. Reserve this path exclusively before spawning another process.
		await writeFile(statePath, JSON.stringify({ service, checkout: root, host, port, nonce }), {
			flag: 'wx',
			mode: 0o600
		});
	}
	const log = await open(logPath, 'a', 0o600);
	const child = spawn(
		'pnpm',
		['exec', 'vite', 'dev', '--host', host, '--port', String(port), '--strictPort'],
		{
			cwd: root,
			detached: true,
			stdio: ['ignore', log.fd, log.fd],
			env: {
				...process.env,
				ENVIRONMENT: 'local',
				MEDIA_STUDIO_RUNTIME: 'local',
				MEDIA_STUDIO_TENANT_REF: 'local-musicvideoshow',
				MEDIA_STUDIO_SIDECAR_NONCE: nonce,
				VITE_BASE_URL: healthUrl.replace('/api/health', ''),
				SENTINEL_API_URL: process.env.SENTINEL_API_URL ?? 'https://dev-sentinel.ocmeregistry.com',
				RIC_GATEWAY_URL: process.env.RIC_GATEWAY_URL ?? 'https://gateway-dev.theric.link',
				KRAKEN_URL: process.env.KRAKEN_URL ?? 'wss://kraken-dev.helixpods.ai',
				KRAKEN_APP_ID: 'musicvideoshow-media-studio',
				MAX_DAILY_SPEND_USD: '0'
			}
		}
	);
	child.unref();
	await log.close();
	const stateTemp = `${statePath}.${process.pid}.tmp`;
	await writeFile(
		stateTemp,
		`${JSON.stringify({ service, pid: child.pid, nonce, checkout: root, host, port, startedAt: new Date().toISOString() }, null, 2)}\n`,
		{ mode: 0o600 }
	);
	await rename(stateTemp, statePath);
	const health = await waitForOwned(nonce, startupProbeAttempts);
	if (!health) {
		if (isolated) {
			// Only the new child handle can be trusted. Never signal a saved PID or
			// its process group, and keep state for reconciliation on failure.
			if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
			throw new Error(`Sidecar did not become healthy; state retained at ${statePath}.`);
		}
		if (!(await terminateOwnedProcess(Number(child.pid)))) {
			throw new Error(
				`Sidecar did not become healthy and could not be stopped; state retained at ${statePath}. Inspect ${logPath}.`
			);
		}
		await rm(statePath, { force: true });
		throw new Error(`Sidecar did not become healthy. Inspect ${logPath}.`);
	}
	console.log(`Media Studio sidecar ready at http://${host}:${port} (pid ${child.pid}).`);
}

async function stop() {
	const state = await readState();
	if (!state) {
		console.log('Media Studio sidecar is not managed by this checkout.');
		return;
	}
	const health = await probe(state.nonce);
	if (!pidAlive(Number(state.pid)) && !(await portOpen())) {
		await rm(statePath, { force: true });
		console.log('Media Studio sidecar was already stopped; stale state cleared.');
		return;
	}
	if (health?.ownership !== 'confirmed' || state.checkout !== root)
		throw new Error(`Refusing to stop pid ${state.pid}: live ownership could not be confirmed.`);
	try {
		process.kill(-state.pid, 'SIGTERM');
	} catch (error) {
		if (error?.code !== 'ESRCH') throw error;
	}
	if (!(await waitForStopped(Number(state.pid)))) {
		throw new Error(`Sidecar did not stop cleanly; state retained at ${statePath}.`);
	}
	await rm(statePath, { force: true });
	console.log('Media Studio sidecar stopped.');
}

async function status() {
	const state = await readState();
	const health = state ? await probe(state.nonce) : await probe();
	if (state && health?.ownership === 'confirmed') {
		console.log(`running ${healthUrl} pid=${state.pid} checkout=${root}`);
		return;
	}
	if (await portOpen()) {
		console.error(`foreign-or-unverified ${host}:${port}`);
		process.exitCode = 2;
		return;
	}
	console.log('stopped');
}

const command = process.argv[2] ?? 'status';
if (command === 'start') await start();
else if (command === 'stop') await stop();
else if (command === 'restart') {
	if (!isolated) await stop();
	await start();
} else if (command === 'status') await status();
else throw new Error(`Unknown sidecar command: ${command}`);
