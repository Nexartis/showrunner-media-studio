// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { createDjMixProduction } from '../../src/lib/dj-mix/production.ts';
import { MAX_LOCAL_JSON_BYTES } from '../../src/lib/server/local-request-guard.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

vi.mock('$app/env/private', () => ({}));
import { GET, PUT } from '../../src/routes/api/local/dj-mix/+server.ts';

let root: string;
let store: ReturnType<typeof createLocalSqliteControlPlaneStore>;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'dj-draft-route-'));
	store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
});

afterEach(() => {
	store.close();
	rmSync(root, { recursive: true, force: true });
});

function event(request: Request) {
	return {
		request,
		url: new URL(request.url),
		platform: {
			env: {
				MEDIA_STUDIO_RUNTIME: 'local',
				MEDIA_STUDIO_ARTIFACT_ROOT: root,
				MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root])
			}
		},
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator' },
			tenantRef: 'test',
			platformServices: { localControlPlane: store }
		}
	} as never;
}

function fixtureBody() {
	const audio = Buffer.from('fixture audio identity');
	const sha256 = createHash('sha256').update(audio).digest('hex');
	const audioPath = join(root, 'recording.wav');
	writeFileSync(audioPath, audio);
	const production = createDjMixProduction(sha256);
	production.annotations = Array.from({ length: 400 }, (_, index) => ({
		id: 'lineage-' + index,
		kind: 'note',
		clock: 'program',
		startSeconds: 1,
		text: 'Editorial source and prompt context. '.repeat(90),
		review: 'candidate'
	}));
	const draft = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Long form production context',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'recording',
					filePath: audioPath,
					sha256,
					byteLength: audio.length,
					durationSeconds: 20,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 24,
					codec: 'pcm_s24le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'track',
				index: 1,
				title: 'Performed track',
				artist: 'QA',
				startSeconds: 0,
				endSeconds: 20
			}
		],
		production,
		branding: {},
		output: {}
	});
	return { projectId: 'large-draft', expectedRevision: 0, draft };
}

it('saves and reads a structured production draft above the adapter former 512 KiB default', async () => {
	const body = JSON.stringify(fixtureBody());
	expect(Buffer.byteLength(body)).toBeGreaterThan(512 * 1024);
	expect(Buffer.byteLength(body)).toBeLessThan(MAX_LOCAL_JSON_BYTES);
	const response = await PUT(
		event(
			new Request('http://127.0.0.1/api/local/dj-mix', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body
			})
		)
	);
	expect(response.status).toBe(200);
	const saved = await response.json();
	expect(saved.record.revision).toBe(1);
	expect(saved.draft.production.annotations).toHaveLength(400);

	const readback = await GET(
		event(new Request('http://127.0.0.1/api/local/dj-mix?projectId=large-draft'))
	);
	expect(readback.status).toBe(200);
	const stored = await readback.json();
	expect(stored.record.sha256).toBe(saved.record.sha256);
	expect(stored.draft.production.annotations[399].text).toBe(
		saved.draft.production.annotations[399].text
	);
});

it('classifies an oversized declared body before reading or creating any project', async () => {
	const request = new Request('http://127.0.0.1/api/local/dj-mix', {
		method: 'PUT',
		headers: {
			'content-type': 'application/json',
			'content-length': String(MAX_LOCAL_JSON_BYTES + 1)
		},
		body: '{}'
	});
	const response = await PUT(event(request));
	expect(response.status).toBe(413);
	expect(await response.json()).toMatchObject({ ok: false, error: 'request_body_too_large' });
	expect(store.getProject('large-draft')).toBeUndefined();
});

it('classifies a streamed oversized body without trusting a missing content length', async () => {
	const request = new Request('http://127.0.0.1/api/local/dj-mix', {
		method: 'PUT',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ padding: 'x'.repeat(MAX_LOCAL_JSON_BYTES) })
	});
	expect(request.headers.has('content-length')).toBe(false);
	const response = await PUT(event(request));
	expect(response.status).toBe(413);
	expect(await response.json()).toMatchObject({ ok: false, error: 'request_body_too_large' });
	expect(store.getProject('large-draft')).toBeUndefined();
});
