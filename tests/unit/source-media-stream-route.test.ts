// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { scanIncomingVideos } from '$lib/server/branding-inventory';
import { sourceStreamSubmissionDigest } from '$lib/server/intake/source-media-node';
import { POST as postSourceStream } from '../../src/routes/api/local/intake/source/stream/+server';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];
const ffmpegAvailable = spawnSync('ffmpeg', ['-version']).status === 0;

afterEach(() => {
	for (const store of stores.splice(0)) {
		if (store.database.open) store.close();
	}
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
	delete process.env.MEDIA_STUDIO_INCOMING_ROOT;
	delete process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE;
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

function allowDecision(action: string, risks: readonly string[]) {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: 'decision-source-stream-test',
		grantId: 'grant-source-stream-test',
		active: true,
		outcome: 'allow',
		evaluatedAt: new Date().toISOString(),
		policy: { id: 'local-source-stream', version: '1', digest: 'source-stream-policy' },
		reasonCodes: ['explicit_source_stream_approval'],
		obligations: risks.map((riskClass) => ({
			type: 'nexartis.action',
			actions: [action],
			riskClass
		})),
		effectiveChain: ['grant-source-stream-test']
	};
}

type Resolver = {
	resolveDecision(input: {
		action: string;
		riskClasses: readonly string[];
		resource: { kind: string; digest: string };
	}): Promise<unknown>;
};

function defaultResolver(calls?: unknown[]): Resolver {
	return {
		async resolveDecision(input) {
			calls?.push(input);
			return allowDecision(input.action, input.riskClasses);
		}
	};
}

function event(
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	body: BodyInit | null,
	url: string,
	headers: Record<string, string> = {},
	resolver: Resolver = defaultResolver()
) {
	const parsed = new URL(url, 'http://127.0.0.1:5176');
	return {
		url: parsed,
		params: {},
		request: new Request(parsed, { method: 'POST', body, headers }),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: store, authority: resolver }
		}
	} as never;
}

describe('local streamed source-media intake', () => {
	it('refuses an unsupported streamed container before custody', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-name-'));
		roots.push(root);
		const store = newStore(root);
		const response = await postSourceStream(
			event(store, new Uint8Array([1, 2, 3]), '/api/local/intake/source/stream', {
				'x-source-file-name': 'notes.txt',
				'x-source-sha256': 'a'.repeat(64)
			})
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'source_media_type_unsupported'
		});
	});

	it('refuses a streamed upload without a source file name', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-noname-'));
		roots.push(root);
		const store = newStore(root);
		const response = await postSourceStream(
			event(store, new Uint8Array([1, 2, 3]), '/api/local/intake/source/stream', {
				'x-source-sha256': 'a'.repeat(64)
			})
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'source_media_file_name_invalid'
		});
	});

	it('requires a lowercase 64-hex content digest before touching disk', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-nosha-'));
		roots.push(root);
		const store = newStore(root);
		const headerSets: Array<Record<string, string>> = [
			{ 'x-source-file-name': 'upload.mp4' },
			{ 'x-source-file-name': 'upload.mp4', 'x-source-sha256': 'A'.repeat(64) },
			{ 'x-source-file-name': 'upload.mp4', 'x-source-sha256': 'abc123' }
		];
		for (const headers of headerSets) {
			const response = await postSourceStream(
				event(store, new Uint8Array([1, 2, 3]), '/api/local/intake/source/stream', headers)
			);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: 'source_media_digest_invalid'
			});
		}
		expect(existsSync(join(root, 'artifacts', 'sources', 'sha256'))).toBe(false);
	});

	it('binds authority to the declared name, length and digest before custody', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-auth-'));
		roots.push(root);
		const store = newStore(root);
		const bytes = new Uint8Array([1, 2, 3, 4]);
		const declared = createHash('sha256').update(bytes).digest('hex');
		const calls: unknown[] = [];
		const response = await postSourceStream(
			event(
				store,
				bytes,
				'/api/local/intake/source/stream',
				{
					'x-source-file-name': 'clip.mp4',
					'x-source-sha256': declared,
					'content-length': String(bytes.byteLength)
				},
				defaultResolver(calls)
			)
		);
		// The bytes are not a video, so custody refuses after authorization.
		expect(response.status).toBe(422);
		const expectedDigest = await sourceStreamSubmissionDigest({
			fileName: 'clip.mp4',
			advertisedByteLength: bytes.byteLength,
			sha256: declared
		});
		expect(calls).toEqual([
			expect.objectContaining({
				action: 'media-studio.ingest-source',
				riskClasses: ['sensitive', 'egress'],
				resource: { kind: 'media-source-sha256', digest: expectedDigest }
			})
		]);
	});

	it('writes zero bytes when authority denies the stream', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-denied-'));
		roots.push(root);
		const store = newStore(root);
		const response = await postSourceStream(
			event(
				store,
				new Uint8Array([1, 2, 3]),
				'/api/local/intake/source/stream',
				{ 'x-source-file-name': 'clip.mp4', 'x-source-sha256': 'a'.repeat(64) },
				{
					async resolveDecision(input) {
						return {
							...allowDecision(input.action, input.riskClasses),
							outcome: 'deny',
							reasonCodes: ['stream_intake_not_authorized']
						};
					}
				}
			)
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'authority_denied' });
		expect(existsSync(join(root, 'artifacts', 'sources', 'sha256'))).toBe(false);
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
				event(store, bytes, '/api/local/intake/source/stream', {
					'x-source-file-name': 'upload.mp4',
					'x-source-sha256': digest,
					'content-length': String(bytes.byteLength)
				})
			);
			const payload = await response.json();
			expect(response.status, JSON.stringify(payload)).toBe(201);
			expect(payload).toMatchObject({
				ok: true,
				data: {
					sourceSha256: digest,
					sourceByteLength: bytes.byteLength,
					sourceMediaType: 'video/mp4',
					sourceFileName: 'upload.mp4',
					brandingReady: true
				}
			});
			expect(
				readFileSync((payload as { data: { privateLocator: string } }).data.privateLocator)
			).toEqual(bytes);
		},
		60_000
	);

	it.skipIf(!ffmpegAvailable)(
		'carries a streamed admission into the Branding Review incoming root',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-incoming-'));
			roots.push(root);
			const incomingRoot = join(root, 'incoming');
			process.env.MEDIA_STUDIO_INCOMING_ROOT = incomingRoot;
			process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = join(root, 'branding-hashes.json');
			const sourcePath = join(root, 'upload.mp4');
			renderSource(sourcePath);
			const bytes = readFileSync(sourcePath);
			const digest = sha256(sourcePath);
			const store = newStore(root);
			const response = await postSourceStream(
				event(store, bytes, '/api/local/intake/source/stream', {
					'x-source-file-name': 'My Show - Bumper.MP4',
					'x-source-sha256': digest,
					'content-length': String(bytes.byteLength)
				})
			);
			const payload = (await response.json()) as {
				data: { incomingPath: string; brandingReady: boolean };
			};
			expect(response.status, JSON.stringify(payload)).toBe(201);
			expect(payload.data.brandingReady).toBe(true);
			expect(payload.data.incomingPath.startsWith(incomingRoot)).toBe(true);
			expect(readFileSync(payload.data.incomingPath)).toEqual(bytes);
			const inventory = scanIncomingVideos(incomingRoot);
			expect(inventory.items).toEqual([
				expect.objectContaining({ sourceSha256: digest, byteLength: bytes.byteLength })
			]);
		},
		60_000
	);

	it.skipIf(!ffmpegAvailable)(
		'reports brandingReady:false with a named class when the incoming root is unusable',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-stream-incoming-bad-'));
			roots.push(root);
			const unusableRoot = join(root, 'incoming-is-a-file');
			writeFileSync(unusableRoot, 'not a directory');
			process.env.MEDIA_STUDIO_INCOMING_ROOT = unusableRoot;
			const sourcePath = join(root, 'upload.mp4');
			renderSource(sourcePath);
			const bytes = readFileSync(sourcePath);
			const digest = sha256(sourcePath);
			const store = newStore(root);
			const response = await postSourceStream(
				event(store, bytes, '/api/local/intake/source/stream', {
					'x-source-file-name': 'upload.mp4',
					'x-source-sha256': digest,
					'content-length': String(bytes.byteLength)
				})
			);
			const payload = await response.json();
			expect(response.status, JSON.stringify(payload)).toBe(201);
			expect(payload).toMatchObject({
				ok: true,
				data: {
					sourceSha256: digest,
					incomingPath: null,
					brandingReady: false,
					brandingErrorClass: 'branding_incoming_root_unwritable'
				}
			});
		},
		60_000
	);
});
