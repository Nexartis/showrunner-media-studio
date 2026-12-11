// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultFinishingProfile } from '../../src/lib/finishing/index.ts';
import {
	filterReviewQueue,
	reviewQueueState,
	type ReviewQueueItem
} from '../../src/lib/review-queue/contracts.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { GET as getReviewQueue } from '../../src/routes/api/local/reviews/+server.ts';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) if (store.database.open) store.close();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function localEvent(
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	path = '/api/local/reviews'
) {
	const url = new URL(path, 'http://127.0.0.1:5176');
	return {
		url,
		params: {},
		request: new Request(url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: store }
		}
	} as never;
}

function queuedItem(id: string, batchId?: string): ReviewQueueItem {
	return {
		job: {
			id,
			projectId: 'review-project',
			briefRevision: 1,
			status: 'queued',
			prompt: 'A rights-cleared candidate for review queue testing.',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 8,
			finishing: createDefaultFinishingProfile(),
			progress: 0,
			specDigest: 'a'.repeat(64),
			submittedBy: 'operator',
			authorityDecisionId: 'decision-review-queue',
			credentialState: 'not_configured',
			estimatedCostUsd: 0,
			actualCostUsd: 0,
			pollCount: 0,
			createdAt: '2026-09-08T10:00:00.000Z',
			updatedAt: '2026-09-08T10:00:00.000Z',
			...(batchId
				? {
						intake: {
							sourceSystem: 'upload' as const,
							externalId: id,
							idempotencyKey: id,
							sourceUpdatedAt: '2026-09-08T10:00:00.000Z',
							batchId
						}
					}
				: {})
		},
		reviewHistory: []
	};
}

describe('review queue projection', () => {
	it('classifies approval before feedback and filters to the latest intake batch', () => {
		const approved = {
			...queuedItem('approved', 'batch-latest'),
			approval: {
				id: 'approval-one',
				receiptId: 'receipt-one',
				decision: 'approve' as const,
				outputSha256: 'b'.repeat(64)
			}
		};
		const older = queuedItem('older', 'batch-older');
		expect(reviewQueueState(approved)).toBe('approved');
		expect(filterReviewQueue([approved, older], 'approved', true)).toEqual([approved]);
	});

	it('lists durable local jobs with review history through the local-only projection', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-review-queue-'));
		roots.push(root);
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts')
		});
		stores.push(store);
		store.createProject({ id: 'review-project', tenantRef: 'local-musicvideoshow', name: 'Review' });
		store.createFixtureGenerationJob({
			id: 'fixture-review-queue-one',
			projectId: 'review-project',
			briefRevision: 1,
			prompt: 'A rights-cleared candidate enters the durable operator review queue.',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 8,
			finishing: createDefaultFinishingProfile(),
			specDigest: 'c'.repeat(64),
			submittedBy: 'operator',
			authorityDecisionId: 'decision-review-queue'
		});

		const response = await getReviewQueue(localEvent(store));
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			data: {
				items: [
					{
						job: { id: 'fixture-review-queue-one', status: 'queued' },
						reviewHistory: []
					}
				]
			}
		});
	});

	it('refuses an unsafe projectId before touching the store', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-review-queue-invalid-'));
		roots.push(root);
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts')
		});
		stores.push(store);

		const response = await getReviewQueue(
			localEvent(store, '/api/local/reviews?projectId=..%2Fescape')
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ ok: false, error: 'review_project_invalid' });
	});

	it('scopes a known project to the trusted local tenant', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-review-queue-tenant-'));
		roots.push(root);
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts')
		});
		stores.push(store);
		store.createProject({
			id: 'other-tenant-project',
			tenantRef: 'other-tenant',
			name: 'Other tenant'
		});

		const response = await getReviewQueue(
			localEvent(store, '/api/local/reviews?projectId=other-tenant-project')
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ ok: false, error: 'review_project_not_found' });
	});
});
