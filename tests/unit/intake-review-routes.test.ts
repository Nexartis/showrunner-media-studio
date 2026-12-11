// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultFinishingProfile } from '../../src/lib/finishing/index.ts';
import { fixtureSubmissionDigest } from '../../src/lib/intake/batch.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import {
	GET as getReviews,
	POST as postReview
} from '../../src/routes/api/local/generations/[id]/reviews/+server.ts';
import { POST as postRevision } from '../../src/routes/api/local/generations/[id]/revisions/+server.ts';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) if (store.database.open) store.close();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function allowDecision(action: string, risks: readonly string[]) {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: `decision-${action}`,
		grantId: 'grant-review-test',
		active: true,
		outcome: 'allow',
		evaluatedAt: new Date().toISOString(),
		policy: { id: 'local-review', version: '1', digest: 'review-policy' },
		reasonCodes: ['explicit_fixture_review'],
		obligations: risks.map((riskClass) => ({
			type: 'nexartis.action',
			actions: [action],
			riskClass
		})),
		effectiveChain: ['grant-review-test']
	};
}

function localEvent(
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	path: string,
	jobId: string,
	init?: RequestInit
) {
	const url = new URL(path, 'http://127.0.0.1:5176');
	return {
		url,
		params: { id: jobId },
		request: new Request(url, init),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner', 'showrunner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: {
				localControlPlane: store,
				authority: {
					async resolveDecision(input: { action: string; riskClasses: readonly string[] }) {
						return allowDecision(input.action, input.riskClasses);
					}
				}
			}
		}
	} as never;
}

function submission(projectId: string, briefRevision: number, brightness = 0) {
	const finishing = createDefaultFinishingProfile();
	finishing.video.brightness = brightness;
	return {
		mode: 'fixture' as const,
		projectId,
		briefRevision,
		prompt: `A rights-cleared violet signal becomes revision ${briefRevision} of the channel bumper.`,
		output: { resolution: '1080p' as const, aspectRatio: '16:9' as const, durationSeconds: 8 },
		finishing,
		referencesRightsComplete: true as const,
		spendApproval: { approved: true as const, amountUsd: 0 as const, currency: 'USD' as const }
	};
}

describe('local review events and fixture revisions', () => {
	it('persists append-only feedback and creates one deterministic successor', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-review-'));
		roots.push(root);
		const store = createLocalSqliteControlPlaneStore({
			path: join(root, 'control-plane.db'),
			artifactRoot: join(root, 'artifacts')
		});
		stores.push(store);
		const first = submission('review-project', 1);
		const parent = store.createFixtureGenerationJob({
			id: 'fixture-review-parent',
			projectId: first.projectId,
			briefRevision: first.briefRevision,
			prompt: first.prompt,
			resolution: first.output.resolution,
			aspectRatio: first.output.aspectRatio,
			durationSeconds: first.output.durationSeconds,
			finishing: first.finishing,
			intake: {
				sourceSystem: 'showrunner',
				externalId: 'review-source',
				idempotencyKey: 'review-source-v1',
				sourceUpdatedAt: '2026-09-08T07:00:00.000Z'
			},
			lineage: { version: 1 },
			specDigest: await fixtureSubmissionDigest(first),
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'decision-parent'
		});
		const ready = await store.processFixtureGenerationJob(parent.id);
		expect(ready.status).toBe('ready_for_review');

		const reviewPayload = {
			idempotencyKey: 'review-parent-safe-area',
			decision: 'needs-work',
			notes: 'Move the logo inside title-safe.',
			reasonCode: 'safe-area',
			timecodeSec: 3.5
		};
		const reviewEvent = () =>
			localEvent(store, `/api/local/generations/${parent.id}/reviews`, parent.id, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(reviewPayload)
			});
		const createdReview = await postReview(reviewEvent());
		const replayedReview = await postReview(reviewEvent());
		const createdReviewBody = (await createdReview.json()) as {
			data: { event: { id: string; outputSha256: string; sha256: string }; duplicate: boolean };
		};
		expect(createdReview.status).toBe(201);
		expect(replayedReview.status).toBe(200);
		expect(createdReviewBody.data).toMatchObject({ duplicate: false });
		expect(createdReviewBody.data.event.outputSha256).toBe(ready.deliveryArtifact?.sha256);
		expect(createdReviewBody.data.event.sha256).toMatch(/^[a-f0-9]{64}$/);

		const listed = await getReviews(
			localEvent(store, `/api/local/generations/${parent.id}/reviews`, parent.id)
		);
		expect((await listed.json()) as object).toMatchObject({
			data: { events: [{ decision: 'needs-work' }] }
		});

		const revised = submission(parent.projectId, 2, 0.08);
		const revisionEvent = (candidate = revised) =>
			localEvent(store, `/api/local/generations/${parent.id}/revisions`, parent.id, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					submission: candidate,
					feedbackId: createdReviewBody.data.event.id
				})
			});
		const unchangedRevision = await postRevision(
			revisionEvent({
				...first,
				briefRevision: 2
			})
		);
		expect(unchangedRevision.status).toBe(409);
		expect((await unchangedRevision.json()) as object).toMatchObject({
			ok: false,
			error: 'fixture_revision_unchanged'
		});
		const createdRevision = await postRevision(revisionEvent());
		const createdRevisionBody = (await createdRevision.json()) as {
			data: {
				job: {
					id: string;
					lineage: { version: number; reprocessOfJobId: string; feedbackId: string };
					intake: { idempotencyKey: string };
				};
				duplicate: boolean;
			};
		};
		const replayedRevision = await postRevision(revisionEvent());
		expect(createdRevision.status).toBe(201);
		expect(replayedRevision.status).toBe(200);
		expect(createdRevisionBody.data).toMatchObject({
			duplicate: false,
			job: {
				lineage: {
					version: 2,
					reprocessOfJobId: parent.id,
					feedbackId: createdReviewBody.data.event.id
				},
				intake: {
					idempotencyKey: `review-source-v1:feedback:${createdReviewBody.data.event.id}`
				}
			}
		});
		expect(store.listFixtureGenerationJobs()).toHaveLength(2);
		expect(() =>
			store.database
				.prepare('UPDATE fixture_review_events SET notes = ? WHERE id = ?')
				.run('tampered', createdReviewBody.data.event.id)
		).toThrow(/fixture review events are immutable/);
	}, 120_000);
});
