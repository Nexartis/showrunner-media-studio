// SPDX-License-Identifier: MIT
import { execFile, execFileSync, spawn } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
const script = resolve('scripts/sidecar-lifecycle.mjs');
const runFile = promisify(execFile);

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('sidecar lifecycle stop safety', () => {
	it('clears dead stale state but retains state for a live unverified process', () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-lifecycle-'));
		roots.push(root);
		const statePath = join(root, 'state.json');
		const env = {
			...process.env,
			MEDIA_STUDIO_SIDECAR_STATE_PATH: statePath,
			MEDIA_STUDIO_SIDECAR_LOG_PATH: join(root, 'sidecar.log'),
			MEDIA_STUDIO_PORT: '65533'
		};

		writeFileSync(
			statePath,
			JSON.stringify({ pid: 999_999, nonce: 'stale', checkout: resolve('.') })
		);
		expect(execFileSync(process.execPath, [script, 'stop'], { env, encoding: 'utf8' })).toContain(
			'stale state cleared'
		);
		expect(existsSync(statePath)).toBe(false);

		writeFileSync(
			statePath,
			JSON.stringify({ pid: process.pid, nonce: 'not-owned', checkout: resolve('.') })
		);
		expect(() =>
			execFileSync(process.execPath, [script, 'stop'], { env, stdio: 'pipe' })
		).toThrow();
		expect(JSON.parse(readFileSync(statePath, 'utf8')).pid).toBe(process.pid);
	});

	it('waits for the owned process and port to close before removing state', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-lifecycle-wait-'));
		roots.push(root);
		const statePath = join(root, 'state.json');
		const child = spawn(
			process.execPath,
			[
				'-e',
				`const http=require('node:http');const server=http.createServer((_q,r)=>{r.setHeader('content-type','application/json');r.end(JSON.stringify({data:{service:'musicvideoshow-media-studio',ownership:'confirmed'}}))});server.listen(0,'127.0.0.1',()=>process.stdout.write(String(server.address().port)+'\\n'));process.on('SIGTERM',()=>setTimeout(()=>server.close(()=>process.exit(0)),600));`
			],
			{ detached: true, stdio: ['ignore', 'pipe', 'pipe'] }
		);
		const port = await new Promise<string>((resolvePort, reject) => {
			child.once('error', reject);
			child.stdout.once('data', (chunk) => resolvePort(String(chunk).trim()));
		});
		writeFileSync(
			statePath,
			JSON.stringify({ pid: child.pid, nonce: 'owned', checkout: resolve('.') })
		);
		const started = Date.now();
		await runFile(process.execPath, [script, 'stop'], {
			env: {
				...process.env,
				MEDIA_STUDIO_SIDECAR_STATE_PATH: statePath,
				MEDIA_STUDIO_SIDECAR_LOG_PATH: join(root, 'sidecar.log'),
				MEDIA_STUDIO_PORT: port
			}
		});
		expect(Date.now() - started).toBeGreaterThanOrEqual(500);
		expect(existsSync(statePath)).toBe(false);
	});

	it('terminates a detached process when startup ownership never confirms', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-lifecycle-failed-start-'));
		roots.push(root);
		const bin = join(root, 'bin');
		mkdirSync(bin);
		const pidPath = join(root, 'child.pid');
		for (const executable of ['ffmpeg', 'ffprobe']) {
			const target = join(bin, executable);
			writeFileSync(target, '#!/bin/sh\nexit 0\n');
			chmodSync(target, 0o700);
		}
		const pnpm = join(bin, 'pnpm');
		writeFileSync(
			pnpm,
			`#!/usr/bin/env node\nrequire('node:fs').writeFileSync(process.env.TEST_CHILD_PID_PATH,String(process.pid));setInterval(()=>{},1000);\n`
		);
		chmodSync(pnpm, 0o700);
		const statePath = join(root, 'state.json');
		await expect(
			runFile(process.execPath, [script, 'start'], {
				env: {
					...process.env,
					PATH: `${bin}:${process.env.PATH}`,
					TEST_CHILD_PID_PATH: pidPath,
					MEDIA_STUDIO_SIDECAR_STATE_PATH: statePath,
					MEDIA_STUDIO_SIDECAR_LOG_PATH: join(root, 'sidecar.log'),
					MEDIA_STUDIO_PORT: '65530',
					MEDIA_STUDIO_STARTUP_PROBE_ATTEMPTS: '8'
				}
			})
		).rejects.toThrow('Sidecar did not become healthy');
		const childPid = Number(readFileSync(pidPath, 'utf8'));
		expect(() => process.kill(childPid, 0)).toThrow();
		expect(existsSync(statePath)).toBe(false);
	});
});
