// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import {
	GET as listReferences,
	POST as uploadReference
} from '../../src/routes/api/projects/[projectId]/references/+server';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) {
		if (store.database.open) store.close();
	}
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function png(): Promise<Buffer> {
	return sharp({
		create: { width: 640, height: 480, channels: 4, background: { r: 40, g: 80, b: 160, alpha: 1 } }
	})
		.png()
		.toBuffer();
}

function decision(outcome: 'allow' | 'deny') {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: `decision-reference-${outcome}`,
		grantId: 'grant-reference-test',
		active: true,
		outcome,
		evaluatedAt: new Date().toISOString(),
		policy: { id: 'local-reference', version: '1', digest: 'reference-policy' },
		reasonCodes: [outcome === 'allow' ? 'explicit_reference_approval' : 'reference_not_authorized'],
		obligations: ['sensitive', 'egress'].map((riskClass) => ({
			type: 'nexartis.action',
			actions: ['media-studio.ingest-reference'],
			riskClass
		})),
		effectiveChain: ['grant-reference-test']
	};
}

function event(
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	body: Buffer,
	projectId: string,
	resolver: (input: unknown) => unknown
) {
	const form = new FormData();
	form.append('file', new File([new Uint8Array(body)], 'reference.png', { type: 'image/png' }));
	const request = {
		headers: new Headers({ 'content-length': String(body.byteLength + 2048) }),
		async formData() {
			return form;
		}
	};
	const url = new URL(
		`http://127.0.0.1:5176/api/projects/${projectId}/references`
	);
	return {
		url,
		params: { projectId },
		request,
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: {
				localControlPlane: store,
				authority: {
					resolveDecision: async (input: unknown) => resolver(input)
				}
			}
		}
	} as never;
}

function getEvent(
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	projectId: string
) {
	const url = new URL(`http://127.0.0.1:5176/api/projects/${projectId}/references`);
	return {
		url,
		params: { projectId },
		request: new Request(url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: store }
		}
	} as never;
}

function newStore(root: string) {
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control-plane.db'),
		artifactRoot: join(root, 'artifacts')
	});
	stores.push(store);
	return store;
}

describe('reference image authority', () => {
	it('denies before custody so a refused reference performs zero store writes', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-reference-deny-'));
		roots.push(root);
		const artifactRoot = join(root, 'artifacts');
		const store = newStore(root);
		const body = await png();
		const projectId = 'reference-denied';
		mkdirSync(artifactRoot, { recursive: true });

		const response = await uploadReference(event(store, body, projectId, () => decision('deny')));
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'authority_denied' });
		expect(store.getProject(projectId)).toBeUndefined();
		expect(store.getReferenceAsset(projectId, 'ref-anything')).toBeUndefined();
		expect(
			store.database
				.prepare<[], { count: number }>('SELECT COUNT(*) AS count FROM reference_assets')
				.get()?.count
		).toBe(0);
	});

	it('returns the authority decision id when the reference is admitted', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-reference-allow-'));
		roots.push(root);
		const store = newStore(root);
		const body = await png();
		const projectId = 'reference-allowed';

		const response = await uploadReference(event(store, body, projectId, () => decision('allow')));
		const payload = (await response.json()) as {
			ok: boolean;
			authorityDecisionId: string;
			asset: { assetId: string; sha256: string };
		};
		expect(response.status, JSON.stringify(payload)).toBe(201);
		expect(payload.authorityDecisionId).toBe('decision-reference-allow');
		expect(payload.asset.sha256).toMatch(/^[a-f0-9]{64}$/u);
		expect(store.getProject(projectId)).toBeDefined();
		expect(store.getReferenceAsset(projectId, payload.asset.assetId)).toBeDefined();
	});

	it('authorises the exact normalised bytes that custody stores', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-reference-digest-'));
		roots.push(root);
		const store = newStore(root);
		const body = await png();
		const projectId = 'reference-digest';
		const authorised: string[] = [];

		const response = await uploadReference(
			event(store, body, projectId, (input) => {
				const resource = (input as { resource?: { digest?: string } }).resource;
				if (resource?.digest) authorised.push(resource.digest);
				return decision('allow');
			})
		);
		const payload = (await response.json()) as {
			asset: { assetId: string; sha256: string };
		};
		expect(response.status, JSON.stringify(payload)).toBe(201);
		const stored = store.getReferenceAsset(projectId, payload.asset.assetId)!;
		expect(authorised).toEqual([stored.sha256]);
		expect(payload.asset.sha256).toBe(stored.sha256);
	});

	it('lists the local store reference assets for the project', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-reference-list-'));
		roots.push(root);
		const store = newStore(root);
		const body = await png();
		const projectId = 'reference-list';

		const upload = await uploadReference(event(store, body, projectId, () => decision('allow')));
		const uploaded = (await upload.json()) as { asset: { assetId: string } };
		const response = await listReferences(getEvent(store, projectId));
		const payload = (await response.json()) as {
			ok: boolean;
			assets: Array<{ assetId: string; sha256: string }>;
		};
		expect(response.status).toBe(200);
		expect(payload.assets.map((asset) => asset.assetId)).toEqual([uploaded.asset.assetId]);
	});

	it('maps the reference limit to 409 instead of a 500', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-reference-limit-'));
		roots.push(root);
		const store = newStore(root);
		const body = await png();
		const projectId = 'reference-limit';
		store.createProject({ id: projectId, tenantRef: 'local-musicvideoshow', name: projectId });
		const insert = store.database.prepare(
			'INSERT INTO reference_assets(id, project_id, sha256, byte_length, media_type, width, height, private_locator, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
		);
		for (let index = 0; index < 30; index += 1) {
			insert.run(
				`ref-existing-${index}`,
				projectId,
				`${index}`.padStart(64, '0'),
				1,
				'image/png',
				640,
				480,
				`/tmp/reference-${index}.png`,
				'local-sidecar-operator',
				new Date(index).toISOString()
			);
		}

		const response = await uploadReference(event(store, body, projectId, () => decision('allow')));
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'reference_limit_reached'
		});
	});

	it('maps a rejected image to a typed 4xx', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-reference-invalid-'));
		roots.push(root);
		const store = newStore(root);
		const tooSmall = await sharp({
			create: {
				width: 200,
				height: 200,
				channels: 4,
				background: { r: 1, g: 2, b: 3, alpha: 1 }
			}
		})
			.png()
			.toBuffer();

		const response = await uploadReference(
			event(store, tooSmall, 'reference-invalid', () => decision('allow'))
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'reference_image_dimensions_invalid'
		});
	});
});
