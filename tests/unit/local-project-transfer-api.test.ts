// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { GET as exportProject } from '../../src/routes/api/local/projects/export/[projectId]/+server';

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function event(authenticated: boolean) {
	const root = mkdtempSync(join(tmpdir(), 'media-studio-project-api-'));
	roots.push(root);
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'control-plane.db') });
	store.createProject({ id: 'bumper-one', tenantRef: 'trusted-local-tenant', name: 'Bumper' });
	return {
		store,
		event: {
			url: new URL('http://127.0.0.1:5176/api/local/projects/export/bumper-one'),
			params: { projectId: 'bumper-one' },
			request: new Request('http://127.0.0.1:5176/api/local/projects/export/bumper-one'),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: authenticated
					? { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] }
					: null,
				tenantRef: 'trusted-local-tenant',
				platformServices: { localControlPlane: store }
			}
		} as never
	};
}

describe('local project transfer API', () => {
	it('requires the authenticated loopback operator', async () => {
		const anonymous = event(false);
		expect((await exportProject(anonymous.event)).status).toBe(401);
		anonymous.store.close();

		const operator = event(true);
		const response = await exportProject(operator.event);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('content-disposition')).toContain('bumper-one.media-studio.json');
		operator.store.close();
	});
});
