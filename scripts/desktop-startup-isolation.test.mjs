// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { probeHttpOrigin, STUDIO_SERVICE_ID } from '../desktop/src/attach.ts';
import { startBundledStudio } from '../desktop/src/runtime.ts';
import { acquireDesktopInstanceLock } from '../desktop/src/server.ts';

const fake = vi.hoisted(() => ({
	env: {},
	argv: [],
	kill: vi.fn(),
	spawn: vi.fn(),
	readFile: vi.fn(),
	writeFile: vi.fn(),
	rename: vi.fn(),
	rm: vi.fn(),
	socket: vi.fn()
}));
vi.mock('node:process', () => ({ default: fake }));
vi.mock('node:child_process', () => ({
	spawn: fake.spawn,
	spawnSync: () => ({ status: 0 })
}));
vi.mock('node:fs/promises', () => ({
	mkdir: vi.fn(),
	readFile: fake.readFile,
	writeFile: fake.writeFile,
	rename: fake.rename,
	rm: fake.rm,
	open: async () => ({ fd: 10, close: vi.fn() })
}));
vi.mock('node:net', () => ({ default: { createConnection: fake.socket } }));

const plan = {
	runtimeRoot: '/fixture/runtime',
	dataDir: '/fixture/data',
	entryPath: '/fixture/runtime/build/index.js',
	nodePath: '/fixture/runtime/node',
	port: 5191
};
const health = (ownership) =>
	Response.json({ ok: true, data: { service: STUDIO_SERVICE_ID, status: 'ok', ownership } });

beforeEach(() => {
	vi.resetAllMocks();
	fake.env = {
		MEDIA_STUDIO_ISOLATED_TEST: '1',
		MEDIA_STUDIO_DISABLE_AUTOPILOT: '1'
	};
	fake.pid = 123456;
	fake.argv = ['node', 'sidecar-lifecycle.mjs', 'start'];
	fake.socket.mockImplementation(() => ({
		setTimeout() {},
		once(event, handler) {
			if (event === 'error') handler({ code: 'ECONNREFUSED' });
		}
	}));
	class ConnectionRefused extends Error {}
	class NotFound extends Error {}
	vi.stubGlobal('Deno', {
		env: { get: (key) => fake.env[key] },
		build: { os: 'darwin' },
		errors: { ConnectionRefused, NotFound },
		readTextFileSync: vi.fn(() => { throw new NotFound(); }),
		mkdirSync: vi.fn(),
		mkdir: vi.fn(),
		writeTextFile: vi.fn(),
		readTextFile: vi.fn(),
		remove: vi.fn(),
		rename: vi.fn(),
		connect: vi.fn().mockRejectedValue(new ConnectionRefused()),
		Command: class {
			constructor(_path, options) {
				this.spawn = () => fake.spawn(options.env);
			}
		}
	});
	vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

describe('disabled desktop startup', () => {
	it('refuses an existing lock without reading, probing or signaling its PID', async () => {
		globalThis.Deno.writeTextFile.mockRejectedValue(new Error('exists'));
		await expect(
			acquireDesktopInstanceLock({
				requireFresh: true,
				lockPath: '/fixture/desktop.lock',
				port: 5180,
				checkout: '/fixture',
				portInUse: async () => false
			})
		).rejects.toThrow('exists');
		expect(globalThis.Deno.writeTextFile.mock.calls[0][2].createNew).toBe(true);
		expect(globalThis.Deno.readTextFile).not.toHaveBeenCalled();
		expect(globalThis.Deno.remove).not.toHaveBeenCalled();
		expect(globalThis.Deno.rename).not.toHaveBeenCalled();
		expect(fake.kill).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([5191, 5176, 5299])(
		'refuses an occupied local candidate on %s before spawn',
		async (port) => {
			globalThis.Deno.readTextFile.mockResolvedValue('{"ports":{"roles":{"media-studio":5299}}}');
			globalThis.Deno.connect.mockImplementation(async (options) => {
				if (options.port === port) return { close: vi.fn() };
				throw new globalThis.Deno.errors.ConnectionRefused();
			});
			await expect(startBundledStudio(plan, 10, '/fixture')).rejects.toThrow(
				'studio_isolation_port_occupied'
			);
			expect(fake.spawn).not.toHaveBeenCalled();
			expect(fetch).not.toHaveBeenCalled();
		}
	);

	it('rejects an explicit URL and inconclusive port checks without fallbacks', async () => {
		fake.env.MEDIA_STUDIO_ORIGIN = 'http://127.0.0.1:5176';
		await expect(startBundledStudio(plan)).rejects.toThrow('studio_isolation_origin_override');
		delete fake.env.MEDIA_STUDIO_ORIGIN;
		globalThis.Deno.connect.mockRejectedValue(new Error('permission denied'));
		await expect(startBundledStudio(plan)).rejects.toThrow('permission denied');
		expect(fake.spawn).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('forwards disabled mode and fresh ownership, rejecting an unclaimed response', async () => {
		fake.env.MEDIA_STUDIO_SIDECAR_NONCE = 'prior';
		fake.spawn.mockReturnValue({ status: new Promise(() => {}), kill: vi.fn() });
		fetch.mockImplementation(async (_url, options) => {
			const env = fake.spawn.mock.calls[0][0];
			return health(
				options.headers?.['x-sidecar-nonce'] === env.MEDIA_STUDIO_SIDECAR_NONCE
					? 'confirmed'
					: 'unclaimed'
			);
		});
		const handle = await startBundledStudio(plan);
		expect(handle.origin).toBe('http://127.0.0.1:5191');
		expect(fake.spawn).toHaveBeenCalledTimes(1);
		const env = fake.spawn.mock.calls[0][0];
		expect(env.MEDIA_STUDIO_DISABLE_AUTOPILOT).toBe('1');
		expect(env.MEDIA_STUDIO_SIDECAR_NONCE).toBeTruthy();
		expect(env.MEDIA_STUDIO_SIDECAR_NONCE).not.toBe('prior');
		expect(await probeHttpOrigin(handle.origin, 100, 'prior')).toBe(false);
	});

	it('fails closed when an unrelated server wins the port during startup and escalates SIGTERM to SIGKILL', async () => {
		const child = { kill: vi.fn(), status: new Promise(() => {}) };
		fake.spawn.mockReturnValue(child);
		fetch.mockResolvedValue(health('unclaimed'));
		expect(await startBundledStudio(plan, 100)).toBeNull();
		expect(fetch).toHaveBeenCalledOnce();
		expect(child.kill).toHaveBeenCalledWith('SIGTERM');
		expect(child.kill).toHaveBeenCalledWith('SIGKILL');
		expect(fake.kill).not.toHaveBeenCalled();
	});

	it('preserves ordinary single-instance attachment when MEDIA_STUDIO_DISABLE_AUTOPILOT=1 without MEDIA_STUDIO_ISOLATED_TEST', async () => {
		fake.env = { MEDIA_STUDIO_DISABLE_AUTOPILOT: '1' };
		fetch.mockResolvedValue(health('unclaimed'));
		const handle = await startBundledStudio(plan);
		handle.stop();
		expect(handle.origin).toBe('http://127.0.0.1:5191');
		expect(fake.spawn).not.toHaveBeenCalled();

		// Normal desktop lock acquisition with MEDIA_STUDIO_DISABLE_AUTOPILOT=1 (no MEDIA_STUDIO_ISOLATED_TEST)
		// adopts an existing instance cleanly instead of failing with createNew.
		const lockVerdict = await acquireDesktopInstanceLock({
			requireFresh: false,
			lockPath: '/fixture/desktop.lock',
			port: 5180,
			checkout: '/fixture',
			portInUse: async () => true,
			instanceResponding: async () => true
		});
		expect(lockVerdict).toEqual({ status: 'existing', pid: undefined, port: 5180 });
	});

	it('unconditionally forwards MEDIA_STUDIO_DISABLE_AUTOPILOT=1 when spawning in non-isolated mode', async () => {
		fake.env = { MEDIA_STUDIO_DISABLE_AUTOPILOT: '1' };
		fake.spawn.mockReturnValue({ status: new Promise(() => {}), kill: vi.fn() });
		let calls = 0;
		fetch.mockImplementation(async () => {
			calls += 1;
			if (calls === 1) throw new Error('not running yet');
			return health('unclaimed');
		});
		const handle = await startBundledStudio(plan, 1000);
		expect(handle.origin).toBe('http://127.0.0.1:5191');
		expect(fake.spawn).toHaveBeenCalledTimes(1);
		const env = fake.spawn.mock.calls[0][0];
		expect(env.MEDIA_STUDIO_DISABLE_AUTOPILOT).toBe('1');
		expect(env.MEDIA_STUDIO_SIDECAR_NONCE).toBeUndefined();
	});

	it('preserves ordinary attachment when disabled mode is not explicit', async () => {
		fake.env = { MEDIA_STUDIO_DISABLE_AUTOPILOT: '0' };
		fetch.mockResolvedValue(health('unclaimed'));
		const handle = await startBundledStudio(plan);
		handle.stop();
		expect(handle.origin).toBe('http://127.0.0.1:5191');
		expect(fake.spawn).not.toHaveBeenCalled();
	});
});

describe('disabled dev sidecar', () => {
	it.each(['start', 'restart'])('never reuses or stops persisted owners on %s', async (command) => {
		fake.argv[2] = command;
		fake.writeFile.mockRejectedValue(new Error('state exists'));
		await expect(import('./sidecar-lifecycle.mjs')).rejects.toThrow('state exists');
		expect(fake.writeFile.mock.calls[0][2].flag).toBe('wx');
		expect(fake.readFile).not.toHaveBeenCalled();
		expect(fake.spawn).not.toHaveBeenCalled();
		expect(fake.kill).not.toHaveBeenCalled();
		expect(fake.rm).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('preserves state when a new child already exited before verification', async () => {
		fake.env.MEDIA_STUDIO_STARTUP_PROBE_ATTEMPTS = '1';
		const child = { pid: 234567, exitCode: 1, unref: vi.fn(), kill: vi.fn() };
		fake.spawn.mockReturnValue(child);
		fetch.mockResolvedValue(health('unclaimed'));
		await expect(import('./sidecar-lifecycle.mjs')).rejects.toThrow('state retained');
		expect(fake.kill).not.toHaveBeenCalled();
		expect(child.kill).not.toHaveBeenCalled();
		expect(fake.rm).not.toHaveBeenCalled();
	});

	it('starts only a fresh disabled dev child with confirmed ownership', async () => {
		fake.spawn.mockReturnValue({ pid: 234567, unref: vi.fn() });
		fetch.mockImplementation(async (_url, options) => {
			const env = fake.spawn.mock.calls[0][2].env;
			return health(
				options.headers['x-sidecar-nonce'] === env.MEDIA_STUDIO_SIDECAR_NONCE
					? 'confirmed'
					: 'unclaimed'
			);
		});
		await import('./sidecar-lifecycle.mjs');
		expect(fake.spawn).toHaveBeenCalledTimes(1);
		expect(fake.spawn.mock.calls[0][2].env.MEDIA_STUDIO_DISABLE_AUTOPILOT).toBe('1');
		expect(fake.kill).not.toHaveBeenCalled();
	});
});
