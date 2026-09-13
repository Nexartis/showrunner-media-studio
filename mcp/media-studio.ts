import { createHash } from 'node:crypto';

import type { ControlPlaneStore, ProjectRecord } from '../src/lib/server/local-sqlite/contracts.ts';
import { requireSourceSha } from '../src/lib/server/source-version.ts';

export class MediaStudioMcpError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly retryable = false
	) {
		super(message);
		this.name = 'MediaStudioMcpError';
	}
}

export interface MutationContext {
	idempotencyKey: string;
	correlationId: string;
	tenantRef: string;
	expectedProjectRevision?: number;
}

export interface MediaStudioMcpApplicationOptions {
	store: ControlPlaneStore;
	sourceSha: string;
	now?: () => string;
}

function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
		.join(',')}}`;
}

function digest(value: unknown): string {
	return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function stableId(prefix: string, value: unknown): string {
	return `${prefix}-${digest(value).slice(0, 32)}`;
}

function assertMutationContext(context: MutationContext): void {
	for (const [field, value] of Object.entries({
		idempotencyKey: context.idempotencyKey,
		correlationId: context.correlationId,
		tenantRef: context.tenantRef
	})) {
		if (!value.trim()) throw new MediaStudioMcpError('invalid_request', `${field} is required`);
	}
	if (
		context.expectedProjectRevision !== undefined &&
		(!Number.isSafeInteger(context.expectedProjectRevision) || context.expectedProjectRevision < 0)
	) {
		throw new MediaStudioMcpError(
			'invalid_request',
			'expectedProjectRevision must be a non-negative safe integer'
		);
	}
}

function assertProjectTenant(project: ProjectRecord, tenantRef: string): void {
	if (project.tenantRef !== tenantRef) {
		throw new MediaStudioMcpError(
			'project_tenant_mismatch',
			'The project does not belong to the requested tenant'
		);
	}
}

export function createMediaStudioMcpApplication(options: MediaStudioMcpApplicationOptions) {
	const sourceSha = requireSourceSha(options.sourceSha);
	const now = options.now ?? (() => new Date().toISOString());

	function unavailable(tool: string): never {
		throw new MediaStudioMcpError(
			'production_adapter_unavailable',
			`${tool} is locked until the live authority, provider, and durable job adapter is bound`
		);
	}

	return {
		mediaCapabilitiesGet() {
			return {
				service: 'musicvideoshow-media-studio',
				contract: 'media-studio-mcp/v1',
				sourceSha,
				storage: { controlPlane: 'canonical-sqlite', duplicateStore: false },
				productionMutations: 'locked',
				tools: {
					media_project_create: 'available',
					media_job_status: 'available',
					media_review_status: 'available',
					media_receipt_get: 'available',
					media_asset_create: 'locked',
					media_compilation_render: 'locked',
					media_master_publish: 'locked'
				}
			};
		},

		mediaProjectCreate(input: MutationContext & { name: string }) {
			assertMutationContext(input);
			if (!input.name.trim()) throw new MediaStudioMcpError('invalid_request', 'name is required');
			if (input.expectedProjectRevision !== undefined && input.expectedProjectRevision !== 0) {
				throw new MediaStudioMcpError(
					'expected_project_revision_mismatch',
					'New projects start at revision 0'
				);
			}
			const identity = {
				tenantRef: input.tenantRef,
				idempotencyKey: input.idempotencyKey
			};
			const projectId = stableId('media-project', identity);
			const existing = options.store.getProject(projectId);
			let project: ProjectRecord;
			let replayed = false;
			if (existing) {
				if (existing.tenantRef !== input.tenantRef || existing.name !== input.name.trim()) {
					throw new MediaStudioMcpError(
						'idempotency_conflict',
						'The idempotency key is already bound to different project input'
					);
				}
				project = existing;
				replayed = true;
			} else {
				project = options.store.createProject({
					id: projectId,
					tenantRef: input.tenantRef,
					name: input.name.trim()
				});
			}
			const outputSha = digest({ projectId, tenantRef: project.tenantRef, name: project.name });
			return {
				jobId: projectId,
				projectId,
				receiptId: stableId('media-receipt', { ...identity, effect: 'project-create' }),
				state: replayed ? 'existing' : 'created',
				replayed,
				correlationId: input.correlationId,
				sourceSha,
				outputSha,
				evidencePath: `media-studio://projects/${projectId}`,
				createdAt: project.createdAt
			};
		},

		mediaJobStatus(input: { jobId: string; tenantRef: string }) {
			const fixtureJob = options.store.getFixtureGenerationJob(input.jobId);
			const job = fixtureJob ?? options.store.getJob(input.jobId);
			if (!job) throw new MediaStudioMcpError('job_not_found', `Job not found: ${input.jobId}`);
			const project = options.store.getProject(job.projectId);
			if (!project) {
				throw new MediaStudioMcpError('project_not_found', `Project not found: ${job.projectId}`);
			}
			assertProjectTenant(project, input.tenantRef);
			return {
				jobId: job.id,
				projectId: job.projectId,
				state: 'status' in job ? job.status : job.state,
				sourceSha,
				evidencePath: `media-studio://jobs/${job.id}`,
				observedAt: now()
			};
		},

		mediaReviewStatus(input: { jobId: string; tenantRef: string }) {
			const evidence = options.store.getFixtureReviewEvidence(input.jobId);
			if (!evidence) {
				throw new MediaStudioMcpError(
					'review_evidence_not_found',
					`Review evidence not found: ${input.jobId}`
				);
			}
			const project = options.store.getProject(evidence.job.projectId);
			if (!project) {
				throw new MediaStudioMcpError(
					'project_not_found',
					`Project not found: ${evidence.job.projectId}`
				);
			}
			assertProjectTenant(project, input.tenantRef);
			return {
				jobId: input.jobId,
				state: evidence.job.status,
				quality: evidence.quality.status,
				approval: evidence.approval ?? null,
				handoff: evidence.handoff ?? null,
				sourceSha,
				evidencePath: `media-studio://jobs/${input.jobId}/review`,
				observedAt: now()
			};
		},

		mediaReceiptGet(input: { jobId: string; receiptId?: string; tenantRef: string }) {
			const review = this.mediaReviewStatus(input);
			const receipts = [review.approval, review.handoff].filter(
				(value): value is NonNullable<typeof value> => value !== null
			);
			if (input.receiptId && !receipts.some((receipt) => receipt.receiptId === input.receiptId)) {
				throw new MediaStudioMcpError(
					'receipt_not_found',
					`Receipt not found for job ${input.jobId}: ${input.receiptId}`
				);
			}
			return {
				jobId: input.jobId,
				receipts: input.receiptId
					? receipts.filter((receipt) => receipt.receiptId === input.receiptId)
					: receipts,
				sourceSha,
				evidencePath: `media-studio://jobs/${input.jobId}/receipts`,
				observedAt: now()
			};
		},

		mediaAssetCreate(input: MutationContext & Record<string, unknown>): never {
			assertMutationContext(input);
			return unavailable('media_asset_create');
		},

		mediaCompilationRender(input: MutationContext & Record<string, unknown>): never {
			assertMutationContext(input);
			return unavailable('media_compilation_render');
		},

		mediaMasterPublish(input: MutationContext & Record<string, unknown>): never {
			assertMutationContext(input);
			return unavailable('media_master_publish');
		}
	};
}

export type MediaStudioMcpApplication = ReturnType<typeof createMediaStudioMcpApplication>;
