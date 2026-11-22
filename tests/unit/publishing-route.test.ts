// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node';

vi.mock('$app/env/private', () => ({}));

import { PUT as genericPut } from '../../src/routes/api/local/drafts/+server';
import { GET, PUT } from '../../src/routes/api/local/publishing/+server';

let store: ReturnType<typeof createLocalSqliteControlPlaneStore>;
let mediaRoot: string;

beforeEach(() => {
	store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
	mediaRoot = mkdtempSync(join(tmpdir(), 'publishing-route-'));
});

afterEach(() => {
	store.close();
	rmSync(mediaRoot, { recursive: true, force: true });
});

function publishingEvent(
	method: 'GET' | 'PUT',
	body?: Record<string, unknown>,
	options: { origin?: string; runtime?: string; actor?: string; query?: string } = {}
) {
	const url = new URL('http://127.0.0.1/api/local/publishing' + (options.query ?? ''));
	return {
		url,
		request: new Request(url, {
			method,
			headers: {
				'content-type': 'application/json',
				origin: options.origin ?? url.origin
			},
			...(body ? { body: JSON.stringify(body) } : {})
		}),
		platform: {
			env: {
				MEDIA_STUDIO_RUNTIME: options.runtime ?? 'local',
				MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([mediaRoot]),
				MEDIA_STUDIO_ARTIFACT_ROOT: join(mediaRoot, 'artifacts')
			}
		},
		locals: {
			user: { isAuthenticated: true, id: options.actor ?? 'local-sidecar-operator' },
			tenantRef: 'publishing-test',
			platformServices: { localControlPlane: store }
		}
	} as never;
}

function releasePackage() {
	const asset = (relativePath: string, data: string) => {
		const bytes = Buffer.from(data);
		writeFileSync(join(mediaRoot, relativePath), bytes);
		return {
			relativePath,
			sha256: createHash('sha256').update(bytes).digest('hex'),
			bytes: bytes.length
		};
	};
	const audio = asset('route.wav', 'synthetic audio custody fixture');
	const artwork = asset('route.png', 'synthetic artwork custody fixture');
	const release = {
		schema: 'showrunner-publishing-release/v1',
		releaseId: 'route-album',
		destination: 'aethrmusik',
		artistHandle: 'route-artist',
		artist: 'Route Artist',
		title: 'Route album',
		albumArtwork: artwork,
		tracks: [
			{
				order: 1,
				title: 'Route song',
				artist: 'Route Artist',
				genre: 'Electronic',
				tags: [],
				description: { en: 'Fixture', es: 'Prueba' },
				source: {
					trackId: 'one',
					versionId: 'master',
					masterSha256: audio.sha256,
					snapshotSha256: 'a'.repeat(64)
				},
				audio: { ...audio, durationSeconds: 2 },
				artwork,
				review: { listening: 'pending', rights: 'pending', explicit: 'pending' }
			}
		]
	};
	const packagePath = join(mediaRoot, 'release-review.json');
	writeFileSync(packagePath, JSON.stringify(release));
	return { packagePath, release };
}

describe('publishing local API', () => {
	it('records launch evidence in the same saved draft through the loopback route', async () => {
		const { packagePath } = releasePackage();
		const imported = await PUT(
			publishingEvent('PUT', { action: 'import', expectedRevision: 0, packagePath })
		);
		expect(imported.status).toBe(200);
		const { record } = await imported.json();
		const response = await PUT(
			publishingEvent('PUT', {
				action: 'record-launch-evidence',
				projectId: record.projectId,
				expectedRevision: record.revision,
				evidence: {
					step: 'album-staged',
					url: 'https://aethrmusik.com/release/route-album',
					observedAt: '2025-01-06T00:30:00Z'
				}
			})
		);
		expect(response.status).toBe(200);
		const loaded = await GET(
			publishingEvent('GET', undefined, { query: '?projectId=' + record.projectId })
		);
		expect(await loaded.json()).toMatchObject({
			record: { revision: 2 },
			launchEvidence: [{ step: 'album-staged', releaseRevision: 1 }]
		});
		const handoff = await GET(
			publishingEvent('GET', undefined, {
				query: '?projectId=' + record.projectId + '&export=handoff&revision=2&destination=mixcloud'
			})
		);
		expect(handoff.status).toBe(409);
		expect(await handoff.json()).toMatchObject({ error: 'publishing_handoff_blocked' });
	});

	it('requires the local runtime operator and refuses cross-origin mutations', async () => {
		expect((await GET(publishingEvent('GET', undefined, { runtime: 'cloud' }))).status).toBe(503);
		expect((await GET(publishingEvent('GET', undefined, { actor: 'other-user' }))).status).toBe(
			401
		);
		const response = await PUT(
			publishingEvent(
				'PUT',
				{ action: 'import', packagePath: 'unused', expectedRevision: 0 },
				{
					origin: 'https://foreign.example'
				}
			)
		);
		expect(response.status).toBe(403);
		expect(
			(await GET(publishingEvent('GET', undefined, { origin: 'https://foreign.example' }))).status
		).toBe(403);
	});

	it('imports a release and returns a path-free export from its saved revision', async () => {
		const { packagePath } = releasePackage();
		const imported = await PUT(
			publishingEvent('PUT', { action: 'import', expectedRevision: 0, packagePath })
		);
		expect(imported.status).toBe(200);
		const body = await imported.json();
		expect(body).toMatchObject({ ok: true, record: { revision: 1 } });
		const projectId = body.record.projectId;
		const saved = await GET(
			publishingEvent('GET', undefined, { query: '?projectId=' + projectId })
		);
		expect((await saved.json()).record.sha256).toBe(body.record.sha256);
		const exported = await GET(
			publishingEvent('GET', undefined, { query: '?projectId=' + projectId + '&export=metadata' })
		);
		expect(exported.status).toBe(200);
		expect(exported.headers.get('cache-control')).toContain('no-store');
		const text = JSON.stringify(await exported.json());
		expect(text).toContain('Route song');
		expect(text).not.toContain(mediaRoot);
		expect(text).not.toContain('snapshotSha256');
	});

	it('classifies malformed and stale reviews without erasing the saved release', async () => {
		const { packagePath } = releasePackage();
		const first = await PUT(
			publishingEvent('PUT', { action: 'import', expectedRevision: 0, packagePath })
		);
		const saved = await first.json();
		const unknown = await PUT(
			publishingEvent('PUT', { action: 'import', expectedRevision: 1, packagePath, connect: true })
		);
		expect(unknown.status).toBe(400);
		const updated = structuredClone(saved.release);
		updated.title = 'Reviewed title';
		expect(
			(
				await PUT(
					publishingEvent('PUT', {
						action: 'review',
						projectId: saved.record.projectId,
						expectedRevision: 1,
						release: updated
					})
				)
			).status
		).toBe(200);
		const stale = await PUT(
			publishingEvent('PUT', {
				action: 'review',
				projectId: saved.record.projectId,
				expectedRevision: 1,
				release: saved.release
			})
		);
		expect(stale.status).toBe(409);
		expect((await stale.json()).ok).toBe(false);
		const latest = await GET(
			publishingEvent('GET', undefined, { query: '?projectId=' + saved.record.projectId })
		);
		expect((await latest.json()).release.title).toBe('Reviewed title');
	});
});

function genericEvent(body: Record<string, unknown>) {
	const url = new URL('http://127.0.0.1/api/local/drafts');
	return {
		url,
		request: new Request(url, {
			method: 'PUT',
			headers: { 'content-type': 'application/json', origin: url.origin },
			body: JSON.stringify(body)
		}),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator' },
			tenantRef: 'publishing-test',
			platformServices: { localControlPlane: store }
		}
	} as never;
}

describe('publishing managed draft boundary', () => {
	it.each(['showrunner-publishing-draft/v1', ' SHOWRUNNER-PUBLISHING-DRAFT/v1\u200b '])(
		'refuses an unchecked publishing creation through generic drafts (%s)',
		async (schema) => {
			const response = await genericPut(
				genericEvent({
					projectId: 'publishing-unchecked',
					name: 'Unchecked release',
					schema,
					expectedRevision: 0,
					spec: { album: 'Unverified input' }
				})
			);
			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({
				ok: false,
				error: 'publishing_revision_required'
			});
			expect(store.getProject('publishing-unchecked')).toBeUndefined();
		}
	);

	it('preserves a publishing draft when generic writes try to change its kind', async () => {
		const projectId = 'publishing-managed';
		store.createProject({ id: projectId, tenantRef: 'publishing-test', name: 'Managed release' });
		const original = store.appendImmutableSpec({
			projectId,
			schema: 'showrunner-publishing-draft/v1',
			spec: { album: 'Managed input' },
			expectedRevision: 0
		});
		const response = await genericPut(
			genericEvent({
				projectId,
				name: 'Overwrite',
				schema: 'generic/v1',
				expectedRevision: 1,
				spec: { album: 'Unmanaged overwrite' }
			})
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			error: 'project_draft_kind_conflict'
		});
		expect(store.getLatestSpec(projectId)).toEqual(original);
	});
});
