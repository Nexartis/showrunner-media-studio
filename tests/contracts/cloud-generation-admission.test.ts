// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { canTransitionGenerationState } from '../../src/lib/server/generation/state';
import {
	cloudGenerationSpecDigest,
	createCloudGenerationAdmissionService,
	parseCloudGenerationSubmission,
	resolveCloudGenerationReferences,
	type CloudAdmissionEvidence,
	type CloudGenerationAdmissionStore,
	type CloudGenerationJobProjection,
	type CloudGenerationLifecycleService,
	type VerifiedProviderObservation
} from '../../src/lib/server/generation/cloud-admission';
import { DELETE } from '../../src/routes/api/generations/[id]/+server';
import { POST } from '../../src/routes/api/generations/+server';
import { POST as RECOVER } from '../../src/routes/api/generations/recovery/+server';
import type { GenerationQueueMessage } from '../../workers/generation/contracts';

const LIVE_BODY = {
	mode: 'live',
	projectId: 'channel-bumper-live',
	briefRevision: 7,
	revisionSnapshotSha256: 'a'.repeat(64),
	spec: {
		kind: 'text-to-video',
		prompt: 'A violet transmission resolves into the Music Video Show ident.',
		output: {
			raster: 'full-hd-1080',
			aspectRatio: '16:9',
			duration: 8,
			container: 'mp4',
			generateAudio: true,
			watermark: false,
			returnLastFrame: false
		}
	},
	referencesRightsComplete: true,
	spendApproval: { approved: true, amountUsd: 1.25, currency: 'USD' }
} as const;

const PRICING = {
	dailyCeilingUsd: 100,
	pricingPolicy: {
		schema: 'media-studio-pricing-policy/v1' as const,
		id: 'test-pricing',
		version: '2026-08-31',
		currency: 'USD' as const,
		providerUsageUnit: 'completion-token' as const,
		microusdPerMillionCompletionTokens: 1_000_000
	}
};

function allowDecision(action = 'media-studio.generate') {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: 'decision-cloud-test',
		grantId: 'grant-cloud-test',
		active: true,
		outcome: 'allow',
		evaluatedAt: new Date().toISOString(),
		policy: { id: 'cloud-test', version: '1', digest: 'policy-digest' },
		reasonCodes: ['explicit_live_approval'],
		obligations: [
			{ type: 'nexartis.action', actions: [action], riskClass: 'openWorld' },
			{ type: 'nexartis.action', actions: [action], riskClass: 'egress' },
			{ type: 'nexartis.action', actions: [action], riskClass: 'additive' }
		],
		effectiveChain: ['grant-cloud-test']
	};
}

function cloudJob(
	status: CloudGenerationJobProjection['status'] = 'queued'
): CloudGenerationJobProjection {
	return {
		id: 'gen-cloud-lifecycle',
		tenantRef: 'musicvideoshow',
		projectId: 'channel-bumper-live',
		briefRevision: 7,
		status,
		revision: 2,
		specDigest: 'b'.repeat(64),
		revisionSnapshotSha256: 'a'.repeat(64),
		submittedBy: 'operator-cloud',
		authorityDecisionId: 'decision-cloud-test',
		approvedMaxUsd: 1.25,
		...(status === 'queued' || status === 'submission_unknown'
			? { providerJobId: 'provider-1' }
			: {}),
		queueDispatchState: 'enqueued',
		createdAt: '2026-08-31T20:00:00.000Z',
		updatedAt: '2026-08-31T20:01:00.000Z'
	};
}

class MemoryLifecycle implements CloudGenerationLifecycleService {
	cancellations = 0;
	reconciliations = 0;
	recoveryEvidence?: VerifiedProviderObservation;

	constructor(public job: CloudGenerationJobProjection) {}

	async getJob(
		jobId: string,
		tenantRef: string
	): Promise<CloudGenerationJobProjection | undefined> {
		return this.job.id === jobId && this.job.tenantRef === tenantRef ? this.job : undefined;
	}

	async requestCancellation(): Promise<{
		job: CloudGenerationJobProjection;
		duplicate: boolean;
	}> {
		if (this.job.status === 'cancel_requested' || this.job.status === 'cancelled') {
			return { job: this.job, duplicate: true };
		}
		this.cancellations += 1;
		this.job = { ...this.job, status: 'cancel_requested', revision: this.job.revision + 1 };
		return { job: this.job, duplicate: false };
	}

	async reconcileSubmissionUnknown(input: {
		observation: VerifiedProviderObservation;
	}): Promise<{ job: CloudGenerationJobProjection; duplicate: boolean }> {
		if (this.recoveryEvidence?.evidenceDigest === input.observation.evidenceDigest) {
			return { job: this.job, duplicate: true };
		}
		this.reconciliations += 1;
		this.recoveryEvidence = input.observation;
		this.job = {
			...this.job,
			...(input.observation.outcome === 'accepted'
				? { status: 'submitted' as const, providerJobId: input.observation.providerJobId }
				: {})
		};
		return { job: this.job, duplicate: false };
	}
}

function lifecycleEvent(input: {
	method: 'DELETE' | 'POST';
	path: string;
	body?: unknown;
	locals: Record<string, unknown>;
	env: Record<string, unknown>;
	params?: Record<string, string>;
}) {
	const platformServices = (input.locals.platformServices ?? {}) as Record<string, unknown>;
	return {
		request: new Request(`https://studio-dev.musicvideoshow.ai${input.path}`, {
			method: input.method,
			headers: { 'content-type': 'application/json' },
			...(input.body === undefined ? {} : { body: JSON.stringify(input.body) })
		}),
		locals: {
			...input.locals,
			platformServices: {
				studioProjectAccess: allowProjectAccess(),
				...platformServices
			}
		},
		platform: { env: input.env },
		params: input.params ?? {}
	} as never;
}

function actorLocals(extra: Record<string, unknown> = {}) {
	return {
		user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
		tenantRef: 'musicvideoshow',
		platformServices: {
			studioProjectAccess: allowProjectAccess(),
			authority: {
				async resolveDecision() {
					return allowDecision();
				}
			}
		},
		...extra
	};
}

function allowProjectAccess() {
	return {
		async authorize() {
			return { role: 'owner' as const, canEdit: true, canShare: true };
		}
	};
}

function event(body: unknown, locals: Record<string, unknown>, env: Record<string, unknown>) {
	const platformServices = (locals.platformServices ?? {}) as Record<string, unknown>;
	return {
		request: new Request('https://studio-dev.musicvideoshow.ai/api/generations', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		}),
		locals: {
			...locals,
			platformServices: {
				studioProjectAccess: allowProjectAccess(),
				...platformServices
			}
		},
		platform: { env }
	} as never;
}

class MemoryAdmissionStore implements CloudGenerationAdmissionStore {
	job?: CloudGenerationJobProjection;
	idempotencyKey?: string;
	evidence?: CloudAdmissionEvidence;

	async claimAdmission(input: {
		job: CloudGenerationJobProjection;
		idempotencyKey: string;
		evidence: CloudAdmissionEvidence;
	}): Promise<
		| { disposition: 'dispatch'; job: CloudGenerationJobProjection }
		| { disposition: 'duplicate'; job: CloudGenerationJobProjection }
	> {
		if (this.job) return { disposition: 'duplicate', job: this.job };
		this.job = input.job;
		this.idempotencyKey = input.idempotencyKey;
		this.evidence = input.evidence;
		return { disposition: 'dispatch', job: input.job };
	}

	async markEnqueued(_jobId: string, at: string): Promise<CloudGenerationJobProjection> {
		if (!this.job) throw new Error('missing test job');
		this.job = { ...this.job, queueDispatchState: 'enqueued', updatedAt: at };
		return this.job;
	}

	async markDispatchFailed(): Promise<void> {
		if (this.job) this.job = { ...this.job, queueDispatchState: 'failed' };
	}

	async getJob(): Promise<CloudGenerationJobProjection | undefined> {
		return this.job;
	}

	async listJobs(): Promise<CloudGenerationJobProjection[]> {
		return this.job ? [this.job] : [];
	}
}

describe('cloud generation admission', () => {
	it('accepts the 30 second bumper boundary and rejects values outside 8–30', () => {
		expect(
			parseCloudGenerationSubmission({
				...LIVE_BODY,
				spec: { ...LIVE_BODY.spec, output: { ...LIVE_BODY.spec.output, duration: 30 } }
			}).spec.output.duration
		).toBe(30);
		for (const duration of [7, 31, 8.5]) {
			expect(() =>
				parseCloudGenerationSubmission({
					...LIVE_BODY,
					spec: { ...LIVE_BODY.spec, output: { ...LIVE_BODY.spec.output, duration } }
				})
			).toThrow();
		}
	});

	it('rejects client delivery URLs and client-authored media metadata', () => {
		const reference = {
			kind: 'image',
			assetId: 'ref-canonical-1',
			projectId: 'channel-bumper-live',
			sha256: 'b'.repeat(64)
		} as const;
		const referenceBody = {
			...LIVE_BODY,
			spec: {
				...LIVE_BODY.spec,
				kind: 'reference-to-video',
				intent: 'create',
				references: [reference]
			},
			referenceRights: [
				{
					assetId: reference.assetId,
					projectId: reference.projectId,
					sha256: reference.sha256,
					ownership: 'owned',
					territory: 'worldwide',
					trademarkCleared: true,
					likenessCleared: true,
					voiceCleared: true,
					providerDisclosureAllowed: true
				}
			]
		} as const;
		expect(() =>
			parseCloudGenerationSubmission({
				...referenceBody,
				spec: {
					...referenceBody.spec,
					references: [
						{
							...reference,
							deliveryUrl: 'https://attacker.example/reference.png',
							format: 'png',
							width: 2048,
							height: 2048,
							byteLength: 42
						}
					]
				}
			})
		).toThrowError(expect.objectContaining({ errorClass: 'queue_message_invalid' }));
	});

	it('persists and queues stable reference identity without a bearer capability', async () => {
		const store = new MemoryAdmissionStore();
		const messages: GenerationQueueMessage[] = [];
		const reference = {
			kind: 'image' as const,
			assetId: 'ref-canonical-2',
			projectId: 'channel-bumper-live',
			sha256: 'c'.repeat(64)
		};
		const submission = parseCloudGenerationSubmission({
			...LIVE_BODY,
			spec: {
				...LIVE_BODY.spec,
				kind: 'reference-to-video',
				intent: 'create',
				references: [reference]
			},
			referenceRights: [
				{
					assetId: reference.assetId,
					projectId: reference.projectId,
					sha256: reference.sha256,
					ownership: 'licensed',
					territory: 'worldwide',
					trademarkCleared: true,
					likenessCleared: true,
					voiceCleared: true,
					providerDisclosureAllowed: true
				}
			]
		});
		const service = createCloudGenerationAdmissionService({
			store,
			...PRICING,
			queue: {
				async send(message) {
					messages.push(message);
				}
			},
			now: () => new Date('2026-08-31T20:00:00.000Z')
		});
		await service.admit({
			submission,
			specDigest: await cloudGenerationSpecDigest(submission),
			actorId: 'operator-cloud',
			authorityDecisionId: 'decision-cloud-test',
			tenantRef: 'musicvideoshow'
		});
		const durableEvidence = JSON.stringify(store.evidence);
		const queuedMessage = JSON.stringify(messages);
		for (const durable of [durableEvidence, queuedMessage]) {
			expect(durable).not.toContain('deliveryUrl');
			expect(durable).not.toContain('/asset/');
			expect(durable).not.toContain('Bearer ');
			expect(durable).not.toContain('attacker.example');
		}
		expect(store.evidence?.rightsSnapshotJson).toContain('operator-cloud');
		expect(store.evidence?.rightsSnapshotJson).toContain('media-studio-rights-snapshot/v2');
	});

	it('resolves reference identity through project membership and canonical D1 custody', async () => {
		const accessChecks: string[] = [];
		const bindings: unknown[][] = [];
		const sha256 = 'd'.repeat(64);
		const submission = parseCloudGenerationSubmission({
			...LIVE_BODY,
			spec: {
				...LIVE_BODY.spec,
				kind: 'reference-to-video',
				intent: 'create',
				references: [
					{
						kind: 'image',
						assetId: 'ref-d1-1',
						projectId: 'source-project',
						sha256
					}
				]
			},
			referenceRights: [
				{
					assetId: 'ref-d1-1',
					projectId: 'source-project',
					sha256,
					ownership: 'owned',
					territory: 'worldwide',
					trademarkCleared: true,
					likenessCleared: true,
					voiceCleared: true,
					providerDisclosureAllowed: true
				}
			]
		});
		const db = {
			prepare() {
				return {
					bind(...values: unknown[]) {
						bindings.push(values);
						return {
							async first() {
								return {
									asset_id: 'ref-d1-1',
									sha256,
									byte_length: 4096,
									media_type: 'image/png',
									width: 640,
									height: 480,
									object_key: 'reference/musicvideoshow/source-project/ref-d1-1/source.png'
								};
							}
						};
					}
				};
			}
		} as unknown as NonNullable<App.Env['STUDIO_DB']>;
		await expect(
			resolveCloudGenerationReferences({
				submission,
				db,
				tenantRef: 'musicvideoshow',
				actorId: 'operator-cloud',
				projectAccessResolver: {
					async authorize(input) {
						accessChecks.push(`${input.actorId}:${input.projectId}`);
						return { role: 'viewer', canEdit: false, canShare: false };
					}
				}
			})
		).resolves.toBe(submission);
		expect(accessChecks).toEqual(['operator-cloud:source-project']);
		expect(bindings).toEqual([['musicvideoshow', 'source-project', 'ref-d1-1']]);
	});

	it('uses only declared durable cancellation and recovery transitions', () => {
		expect(canTransitionGenerationState('admitted', 'cancelled')).toBe(true);
		expect(canTransitionGenerationState('submitted', 'cancel_requested')).toBe(true);
		expect(canTransitionGenerationState('queued', 'cancel_requested')).toBe(true);
		expect(canTransitionGenerationState('cancel_requested', 'cancelled')).toBe(true);
		expect(canTransitionGenerationState('submission_unknown', 'submitted')).toBe(true);
		expect(canTransitionGenerationState('running', 'cancel_requested')).toBe(false);
	});
	it('queues one canonical message and returns the same job for duplicate admission', async () => {
		const store = new MemoryAdmissionStore();
		const messages: GenerationQueueMessage[] = [];
		const service = createCloudGenerationAdmissionService({
			store,
			...PRICING,
			queue: {
				async send(message) {
					messages.push(message);
				}
			},
			now: () => new Date('2026-08-31T20:00:00.000Z')
		});
		const submission = parseCloudGenerationSubmission(LIVE_BODY);
		const specDigest = await cloudGenerationSpecDigest(submission);
		const admission = {
			submission,
			specDigest,
			actorId: 'operator-cloud',
			authorityDecisionId: 'decision-cloud-test',
			tenantRef: 'musicvideoshow'
		};

		const first = await service.admit(admission);
		const duplicate = await service.admit({ ...admission, actorId: 'second-authorized-operator' });

		expect(first.duplicate).toBe(false);
		expect(duplicate).toEqual({ job: first.job, duplicate: true });
		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({
			jobId: first.job.id,
			idempotencyKey: store.idempotencyKey,
			revisionSnapshotSha256: LIVE_BODY.revisionSnapshotSha256,
			approvedMaxUsd: 1.25,
			submissionContext: { safetyIdentifier: 'operator-cloud' }
		});
		expect(first.job.specDigest).toBe(specDigest);
	});

	it('admits the browser request through fresh server authority into the Queue service', async () => {
		const store = new MemoryAdmissionStore();
		const messages: GenerationQueueMessage[] = [];
		const resolverResources: unknown[] = [];
		const service = createCloudGenerationAdmissionService({
			store,
			...PRICING,
			queue: {
				async send(message) {
					messages.push(message);
				}
			},
			now: () => new Date('2026-08-31T20:00:00.000Z')
		});
		const response = await POST(
			event(
				LIVE_BODY,
				{
					user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
					tenantRef: 'musicvideoshow',
					platformServices: {
						authority: {
							async resolveDecision(input: { resource: unknown }) {
								resolverResources.push(input.resource);
								return allowDecision();
							}
						},
						generationAdmission: service
					}
				},
				{
					MEDIA_STUDIO_RUNTIME: 'cloudflare',
					MAX_DAILY_SPEND_USD: '5',
					SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS: '1',
					SEEDANCE_PRICING_VERSION: 'test-v1',
					STUDIO_DB: {},
					GENERATION_QUEUE: {}
				}
			)
		);
		const body = (await response.json()) as {
			data: { job: CloudGenerationJobProjection; duplicate: boolean };
		};

		expect(response.status).toBe(202);
		expect(body.data.duplicate).toBe(false);
		expect(body.data.job.queueDispatchState).toBe('enqueued');
		expect(messages).toHaveLength(1);
		expect(resolverResources).toEqual([
			{ kind: 'generation-spec-sha256', digest: body.data.job.specDigest }
		]);
	});

	it('rejects live admission in the local runtime even with valid authority', async () => {
		const response = await POST(
			event(LIVE_BODY, actorLocals(), {
				MEDIA_STUDIO_RUNTIME: 'local',
				MAX_DAILY_SPEND_USD: '0'
			})
		);
		const body = (await response.json()) as { error: string };
		expect(response.status).toBe(403);
		expect(body.error).toBe('live_generation_forbidden');
	});

	it('fails closed when cloud spend or bindings are not configured', async () => {
		const response = await POST(
			event(LIVE_BODY, actorLocals(), {
				MEDIA_STUDIO_RUNTIME: 'cloudflare',
				MAX_DAILY_SPEND_USD: '0'
			})
		);
		const body = (await response.json()) as { error: string };
		expect(response.status).toBe(503);
		expect(body.error).toBe('live_generation_misconfigured');
	});

	it('ignores a forged request-body authority decision', async () => {
		const response = await POST(
			event(
				{ ...LIVE_BODY, authorityDecision: allowDecision() },
				{
					user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
					platformServices: {}
				},
				{
					MEDIA_STUDIO_RUNTIME: 'cloudflare',
					MAX_DAILY_SPEND_USD: '5',
					SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS: '1',
					SEEDANCE_PRICING_VERSION: 'test-v1',
					STUDIO_DB: {},
					GENERATION_QUEUE: {}
				}
			)
		);
		const body = (await response.json()) as { error_class: string };
		expect(response.status).toBe(503);
		expect(body.error_class).toBe('authority_resolver_unavailable');
	});

	it('binds live cancellation to tenant, exact digest and a durable idempotent request', async () => {
		const lifecycle = new MemoryLifecycle(cloudJob('queued'));
		const authorityCalls: Array<Record<string, unknown>> = [];
		const locals = {
			user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
			tenantRef: 'musicvideoshow',
			platformServices: {
				generationLifecycle: lifecycle,
				authority: {
					async resolveDecision(input: Record<string, unknown>) {
						authorityCalls.push(input);
						return allowDecision('media-studio.cancel-generation');
					}
				}
			}
		};
		const request = () =>
			lifecycleEvent({
				method: 'DELETE',
				path: `/api/generations/${lifecycle.job.id}`,
				params: { id: lifecycle.job.id },
				locals,
				env: { MEDIA_STUDIO_RUNTIME: 'cloudflare', MEDIA_STUDIO_TENANT_REF: 'musicvideoshow' }
			});

		const first = await DELETE(request());
		const duplicate = await DELETE(request());
		const duplicateBody = (await duplicate.json()) as { data: { duplicate: boolean } };

		expect(first.status).toBe(202);
		expect(duplicateBody.data.duplicate).toBe(true);
		expect(lifecycle.cancellations).toBe(1);
		expect(authorityCalls[0]).toMatchObject({
			action: 'media-studio.cancel-generation',
			resource: { kind: 'generation-spec-sha256', digest: lifecycle.job.specDigest }
		});
	});

	it('does not reveal a live cancellation target across tenants', async () => {
		const lifecycle = new MemoryLifecycle(cloudJob('queued'));
		const response = await DELETE(
			lifecycleEvent({
				method: 'DELETE',
				path: `/api/generations/${lifecycle.job.id}`,
				params: { id: lifecycle.job.id },
				locals: {
					user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
					tenantRef: 'another-tenant',
					platformServices: { generationLifecycle: lifecycle }
				},
				env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' }
			})
		);
		expect(response.status).toBe(404);
		expect(lifecycle.cancellations).toBe(0);
	});

	it('ignores forged cancellation authority supplied in the request body', async () => {
		const lifecycle = new MemoryLifecycle(cloudJob('queued'));
		const response = await DELETE(
			lifecycleEvent({
				method: 'DELETE',
				path: `/api/generations/${lifecycle.job.id}`,
				params: { id: lifecycle.job.id },
				body: { authorityDecision: allowDecision('media-studio.cancel-generation') },
				locals: {
					user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
					tenantRef: 'musicvideoshow',
					platformServices: { generationLifecycle: lifecycle }
				},
				env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' }
			})
		);
		expect(response.status).toBe(503);
		expect(lifecycle.cancellations).toBe(0);
	});

	it('reconciles verified submission_unknown evidence idempotently without queue submission', async () => {
		const lifecycle = new MemoryLifecycle(cloudJob('submission_unknown'));
		let observations = 0;
		const evidence: VerifiedProviderObservation = {
			outcome: 'accepted',
			providerJobId: 'provider-observed-1',
			evidenceDigest: 'c'.repeat(64),
			observedAt: '2026-08-31T20:05:00.000Z'
		};
		const locals = {
			user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
			tenantRef: 'musicvideoshow',
			platformServices: {
				generationLifecycle: lifecycle,
				authority: {
					async resolveDecision() {
						return allowDecision('media-studio.reconcile-generation');
					}
				},
				generationRecoveryObserver: {
					async observe() {
						observations += 1;
						return evidence;
					}
				}
			}
		};
		const request = () =>
			lifecycleEvent({
				method: 'POST',
				path: '/api/generations/recovery',
				body: {
					mode: 'live',
					jobId: lifecycle.job.id,
					observation: {
						outcome: 'accepted',
						providerJobId: 'untrusted-candidate',
						evidenceToken: 'provider-evidence-token'
					}
				},
				locals,
				env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' }
			});

		const first = await RECOVER(request());
		const duplicate = await RECOVER(request());
		const firstBody = (await first.json()) as {
			data: { job: CloudGenerationJobProjection; repeatedSubmission: boolean };
		};
		const duplicateBody = (await duplicate.json()) as { data: { duplicate: boolean } };

		expect(firstBody.data.job.providerJobId).toBe('provider-observed-1');
		expect(firstBody.data.repeatedSubmission).toBe(false);
		expect(duplicateBody.data.duplicate).toBe(true);
		expect(lifecycle.reconciliations).toBe(1);
		expect(observations).toBe(2);
	});

	it('fails live recovery closed for forged authority or missing server observation', async () => {
		const lifecycle = new MemoryLifecycle(cloudJob('submission_unknown'));
		const body = {
			mode: 'live',
			jobId: lifecycle.job.id,
			authorityDecision: allowDecision('media-studio.reconcile-generation'),
			observation: { outcome: 'not_found', evidenceToken: 'provider-evidence-token' }
		};
		const forged = await RECOVER(
			lifecycleEvent({
				method: 'POST',
				path: '/api/generations/recovery',
				body,
				locals: {
					user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
					tenantRef: 'musicvideoshow',
					platformServices: { generationLifecycle: lifecycle }
				},
				env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' }
			})
		);
		expect(forged.status).toBe(503);

		const missingObserver = await RECOVER(
			lifecycleEvent({
				method: 'POST',
				path: '/api/generations/recovery',
				body,
				locals: {
					user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
					tenantRef: 'musicvideoshow',
					platformServices: {
						generationLifecycle: lifecycle,
						authority: {
							async resolveDecision() {
								return allowDecision('media-studio.reconcile-generation');
							}
						}
					}
				},
				env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' }
			})
		);
		expect(missingObserver.status).toBe(503);
	});

	it('does not expose submission_unknown recovery across tenants', async () => {
		const lifecycle = new MemoryLifecycle(cloudJob('submission_unknown'));
		let observerCalls = 0;
		const response = await RECOVER(
			lifecycleEvent({
				method: 'POST',
				path: '/api/generations/recovery',
				body: {
					mode: 'live',
					jobId: lifecycle.job.id,
					observation: { outcome: 'not_found', evidenceToken: 'provider-evidence-token' }
				},
				locals: {
					user: { isAuthenticated: true, id: 'operator-cloud', roles: ['owner'] },
					tenantRef: 'another-tenant',
					platformServices: {
						generationLifecycle: lifecycle,
						generationRecoveryObserver: {
							async observe() {
								observerCalls += 1;
								return {
									outcome: 'not_found' as const,
									evidenceDigest: 'd'.repeat(64),
									observedAt: '2026-08-31T20:05:00.000Z'
								};
							}
						}
					}
				},
				env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' }
			})
		);
		expect(response.status).toBe(404);
		expect(observerCalls).toBe(0);
		expect(lifecycle.reconciliations).toBe(0);
	});
});
