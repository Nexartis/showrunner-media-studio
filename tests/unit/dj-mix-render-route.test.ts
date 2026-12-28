// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { createDjMixDraftService } from '../../src/lib/server/dj-mix-drafts.ts';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
const mock = vi.hoisted(() => ({ outputPath: '', planPath: '' }));
vi.mock('$app/env/private', () => ({}));
vi.mock('../../mcp/native-dj-mix-render.ts', async () => {
	const actual = await vi.importActual<typeof import('../../mcp/native-dj-mix-render.ts')>(
		'../../mcp/native-dj-mix-render.ts'
	);
	return {
		...actual,
		renderNativeDjMix: vi.fn(async () => ({
			artifactUri: 'media-studio://dj-mixes/fixture/output.mp4',
			outputPath: mock.outputPath,
			planPath: mock.planPath,
			byteLength: 42,
			sha256: 'a'.repeat(64),
			durationSeconds: 10
		}))
	};
});
import { renderNativeDjMix } from '../../mcp/native-dj-mix-render.ts';
import { POST } from '../../src/routes/api/local/dj-mix/render/+server.ts';
let root: string,
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	record: { revision: number; sha256: string };
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'dj-render-route-'));
	store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
	const audio = join(root, 'recording.wav');
	writeFileSync(audio, 'fixture only');
	const draft = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Route fixture',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'one',
					filePath: audio,
					sha256: 'a'.repeat(64),
					byteLength: 12,
					durationSeconds: 10,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [{ id: 'one', index: 1, startSeconds: 0, endSeconds: 10, title: 'One', artist: 'QA', splits: [{creatorName: 'QA', role: 'artist', sharePercent: 100}] }],
		branding: {},
		output: {}
	});
	record = createDjMixDraftService(store, 'test', [root]).save({
		projectId: 'route-fixture',
		expectedRevision: 0,
		draft
	}).record;
	const dir = join(root, 'artifacts', 'dj-mixes', 'fixture');
	mkdirSync(dir, { recursive: true });
	mock.outputPath = join(dir, 'output.mp4');
	mock.planPath = join(dir, 'render-plan.json');
	writeFileSync(mock.outputPath, 'render fixture');
	writeFileSync(mock.planPath, '{}');
	vi.clearAllMocks();
});
afterEach(() => {
	store.close();
	rmSync(root, { recursive: true, force: true });
});
function event(config: Record<string, string> = {}, body: Record<string, unknown> = {}) {
	const url = new URL('http://127.0.0.1/api/local/dj-mix/render');
	return {
		url,
		request: new Request(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				projectId: 'route-fixture',
				expectedRevision: record.revision,
				expectedSha256: record.sha256,
				...body
			})
		}),
		platform: {
			env: {
				MEDIA_STUDIO_RUNTIME: 'local',
				MEDIA_STUDIO_ARTIFACT_ROOT: join(root, 'artifacts'),
				...config
			}
		},
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator' },
			tenantRef: 'test',
			platformServices: { localControlPlane: store }
		}
	} as never;
}
it('honors explicit FFmpeg and FFprobe configuration on the local HTTP render lane', async () => {
	const response = await POST(
		event({
			MEDIA_STUDIO_FFMPEG_PATH: '/explicit/tools/ffmpeg',
			MEDIA_STUDIO_FFPROBE_PATH: '/explicit/tools/ffprobe'
		})
	);
	expect(response.status).toBe(200);
	expect(vi.mocked(renderNativeDjMix).mock.calls[0][1]).toMatchObject({
		ffmpegPath: '/explicit/tools/ffmpeg',
		ffprobePath: '/explicit/tools/ffprobe'
	});
	const body = await response.json();
	expect(Object.keys(body.sidecars)).toHaveLength(6);
	expect(readFileSync(body.sidecars['tracklist.json'], 'utf8')).toContain('Route fixture');
});
it('chunks a full export and keeps a bounded proof single-pass', async () => {
	expect((await POST(event())).status).toBe(200);
	expect(vi.mocked(renderNativeDjMix).mock.calls.at(-1)?.[1]).toMatchObject({
		chunkSeconds: 300,
		timeoutMs: 21_600_000
	});
	for (const durationLimitSeconds of [2, 10]) {
		const proof = await POST(event({}, { durationLimitSeconds }));
		expect(proof.status).toBe(200);
		expect((await proof.json()).didBinding).toMatchObject({ state: 'proof', effect: 'none' });
	}
	expect(vi.mocked(renderNativeDjMix).mock.calls.at(-1)?.[1]?.chunkSeconds).toBeUndefined();
});
it('retains native default binary resolution when no override is configured', async () => {
	expect((await POST(event())).status).toBe(200);
	const options = vi.mocked(renderNativeDjMix).mock.calls[0][1];
	expect(options.ffmpegPath).toBeUndefined();
	expect(options.ffprobePath).toBeUndefined();
});
it('classifies immutable-delivery conflicts without repairing or overwriting existing metadata', async () => {
	const first = await POST(event());
	const body = await first.json();
	const path = body.sidecars['tracklist.json'];
	writeFileSync(path, 'tampered');
	const response = await POST(event());
	expect(response.status).toBe(409);
	expect(JSON.stringify(await response.json())).toContain('dj_mix_delivery_idempotency_conflict');
	expect(readFileSync(path, 'utf8')).toBe('tampered');
});
