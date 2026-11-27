// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env/private', () => ({}));

import { GET, PUT } from '../../src/routes/api/local/curation/+server.ts';

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'curation-route-'));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function localEvent(request: Request, overrides: Record<string, string> = {}) {
	return {
		request,
		url: new URL(request.url),
		platform: {
			env: {
				MEDIA_STUDIO_RUNTIME: 'local',
				MEDIA_STUDIO_CURATION_STORE_ROOT: root,
				MEDIA_STUDIO_CURATION_ROOTS_JSON: '[]',
				...overrides
			}
		},
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator' },
			tenantRef: 'test',
			platformServices: { localControlPlane: {} }
		}
	} as never;
}

function saveRequest(body: unknown): Request {
	return new Request('http://127.0.0.1/api/local/curation', {
		method: 'PUT',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

describe('curation route', () => {
	it('lists an empty curated inventory with query metadata', async () => {
		const response = await GET(
			localEvent(new Request('http://127.0.0.1/api/local/curation?q=sunset&sort=title&limit=10'))
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body).toMatchObject({
			ok: true,
			items: [],
			total: 0,
			offset: 0,
			limit: 10,
			query: { q: 'sunset', sort: 'title', limit: 10 },
			warnings: []
		});
	});

	it('saves a sequence, reads it back, and refuses a stale revision', async () => {
		const first = await PUT(
			localEvent(
				saveRequest({
					expectedRevision: 0,
					sequence: { id: 'mix-one', name: 'Mix One', items: ['cur-a', 'cur-b'] }
				})
			)
		);
		expect(first.status).toBe(200);
		const saved = await first.json();
		expect(saved.sequence).toMatchObject({ id: 'mix-one', revision: 1, items: ['cur-a', 'cur-b'] });

		const conflict = await PUT(
			localEvent(
				saveRequest({
					expectedRevision: 0,
					sequence: { id: 'mix-one', name: 'Stale', items: [] }
				})
			)
		);
		expect(conflict.status).toBe(409);
		expect((await conflict.json()).error).toBe('curation_sequence_revision_conflict');

		const listed = await GET(
			localEvent(new Request('http://127.0.0.1/api/local/curation?sequences=1'))
		);
		expect((await listed.json()).sequences).toHaveLength(1);

		const readback = await GET(
			localEvent(new Request('http://127.0.0.1/api/local/curation?sequenceId=mix-one'))
		);
		expect((await readback.json()).sequence.items).toEqual(['cur-a', 'cur-b']);

		const missing = await GET(
			localEvent(new Request('http://127.0.0.1/api/local/curation?sequenceId=missing'))
		);
		expect(missing.status).toBe(404);
		expect((await missing.json()).error).toBe('curation_sequence_not_found');
	});

	it('refuses malformed query parameters', async () => {
		const response = await GET(
			localEvent(new Request('http://127.0.0.1/api/local/curation?limit=not-a-number'))
		);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toBe('curation_query_invalid');
	});

	it('refuses malformed root configuration', async () => {
		const response = await GET(
			localEvent(new Request('http://127.0.0.1/api/local/curation'), {
				MEDIA_STUDIO_CURATION_ROOTS_JSON: '{}'
			})
		);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toBe('curation_roots_invalid');
	});
});
