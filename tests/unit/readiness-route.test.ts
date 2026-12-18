// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env/private', () => ({}));

import { GET } from '../../src/routes/api/local/readiness/+server';

const tempDirs: string[] = [];
const prevEnv = {
	MEDIA_STUDIO_RUNTIME: process.env.MEDIA_STUDIO_RUNTIME,
	MEDIA_STUDIO_DESKTOP_RUNTIME: process.env.MEDIA_STUDIO_DESKTOP_RUNTIME,
	MEDIA_STUDIO_DB_PATH: process.env.MEDIA_STUDIO_DB_PATH,
	MEDIA_STUDIO_WORKING_STORAGE: process.env.MEDIA_STUDIO_WORKING_STORAGE,
	MEDIA_STUDIO_ARTIFACT_ROOT: process.env.MEDIA_STUDIO_ARTIFACT_ROOT,
	DJ_SETS_OUT: process.env.DJ_SETS_OUT
};

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
	for (const [k, v] of Object.entries(prevEnv)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
});

function makeEvent(opts: { authenticated?: boolean; runtime?: string } = {}) {
	const url = new URL('http://127.0.0.1:5191/api/local/readiness');
	return {
		url,
		request: new Request(url, { headers: { host: '127.0.0.1:5191' } }),
		platform: { env: { MEDIA_STUDIO_RUNTIME: opts.runtime ?? 'local' } },
		locals:
			opts.authenticated === false
				? { user: null, tenantRef: undefined }
				: {
						user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['operator'] },
						tenantRef: 'local-musicvideoshow'
					},
		fetch
	} as unknown as Parameters<typeof GET>[0];
}

describe('GET /api/local/readiness', () => {
	it('rejects non-operator callers with 401', async () => {
		const res = await GET(makeEvent({ authenticated: false }));
		expect(res.status).toBe(401);
	});

	it('returns structured checks with cache-control: no-store even when working storage is offline', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'aimvs-readiness-'));
		tempDirs.push(dir);
		process.env.MEDIA_STUDIO_DESKTOP_RUNTIME = '1';
		process.env.MEDIA_STUDIO_DB_PATH = join(dir, 'studio.db');
		process.env.MEDIA_STUDIO_ARTIFACT_ROOT = join(dir, 'artifacts');
		process.env.DJ_SETS_OUT = join(dir, 'dj-sets');
		// Point working storage at an unmounted external volume so workingStorageStatus() reports offline.
		process.env.MEDIA_STUDIO_WORKING_STORAGE = JSON.stringify({
			schema: 'studio-working-storage/v1',
			locationId: 'missing-nas',
			volume: '/Volumes/NonExistentStudioShare',
			identity: 'id-123',
			workspace: 'studio-test'
		});

		const res = await GET(makeEvent());
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('no-store');
		const body = (await res.json()) as {
			ok: boolean;
			desktopRuntime: boolean;
			ready: boolean;
			checks: Array<{ id: string; status: string; required: boolean }>;
		};
		expect(body.ok).toBe(true);
		expect(body.desktopRuntime).toBe(true);
		expect(body.ready).toBe(false);
		const ids = body.checks.map((c) => c.id);
		expect(ids).toEqual([
			'media_engine',
			'working_storage',
			'showrunner_connection',
			'catalog_health',
			'codrive_and_automation'
		]);
		expect(body.checks.find((c) => c.id === 'working_storage')?.status).toBe('action_required');
	});
});
