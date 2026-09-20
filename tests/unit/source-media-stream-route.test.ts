import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { POST as postSourceStream } from '../../src/routes/api/local/intake/source/stream/+server';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];
const ffmpegAvailable = spawnSync('ffmpeg', ['-version']).status === 0;

afterEach(() => {
	for (const store of stores.splice(0)) {
		if (store.database.open) store.close();
	}
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function renderSource(path: string, color = 'red'): void {
	const result = spawnSync(
		'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-f',
			'lavfi',
			'-i',
			`color=c=${color}:size=320x180:rate=12:duration=8`,
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=440:sample_rate=48000:duration=8',
			'-c:v',
			'libx264',
			'-pix_fmt',
			'yuv420p',
			'-c:a',
			'aac',
			'-shortest',
			'-movflags',
			'+faststart',
			'-threads',
			'1',
			'-y',
			path
		],
		{ encoding: 'utf8', timeout: 30_000 }
	);
	if (result.status !== 0) throw new Error(`test_source_render_failed:${result.stderr}`);
}

function sha256(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function newStore(root: string) {
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control-plane.db'),
		artifactRoot: join(root, 'artifacts'),
		mediaProcessTimeoutMs: 120_000
	});
	stores.push(store);
	return store;
}

function event(
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	body: BodyInit,
	url: string
) {
	const parsed = new URL(url, 'http://127.0.0.1:5176');
	return {
		url: parsed,
		params: {},
		request: new Request(parsed, { method: 'POST', body }),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: store }
		}
	} as never;
}

describe('local streamed source-media intake', () => {
	it('refuses an unsupported streamed container before custody', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-name-'));
		roots.push(root);
		const store = newStore(root);
		const response = await postSourceStream(
			event(store, new Uint8Array([1, 2, 3]), '/api/local/intake/source/stream?fileName=notes.txt')
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: 'source_media_type_unsupported' }
		});
	});

	it('refuses a streamed upload without a source file name', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-noname-'));
		roots.push(root);
		const store = newStore(root);
		const response = await postSourceStream(
			event(store, new Uint8Array([1, 2, 3]), '/api/local/intake/source/stream')
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: { code: 'source_media_file_name_invalid' }
		});
	});

	it.skipIf(!ffmpegAvailable)(
		'streams request body bytes into verified content-addressed custody',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-ok-'));
			roots.push(root);
			const sourcePath = join(root, 'upload.mp4');
			renderSource(sourcePath);
			const bytes = readFileSync(sourcePath);
			const digest = sha256(sourcePath);
			const store = newStore(root);
			const response = await postSourceStream(
				event(store, bytes, '/api/local/intake/source/stream?fileName=upload.mp4')
			);
			const payload = await response.json();
			expect(response.status, JSON.stringify(payload)).toBe(201);
			expect(payload).toMatchObject({
				ok: true,
				data: {
					sourceSha256: digest,
					sourceByteLength: bytes.byteLength,
					sourceMediaType: 'video/mp4',
					sourceFileName: 'upload.mp4'
				}
			});
			expect(
				readFileSync((payload as { data: { privateLocator: string } }).data.privateLocator)
			).toEqual(bytes);
		},
		60_000
	);
});
