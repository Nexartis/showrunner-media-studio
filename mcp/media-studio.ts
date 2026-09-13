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
	expectedProjectRevision?: number;
}

export interface MediaStudioMcpApplicationOptions {
	store: ControlPlaneStore;
	sourceSha: string;
	tenantRef: string;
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
		correlationId: context.correlationId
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
	const tenantRef = options.tenantRef.trim();
	if (!tenantRef) {
		throw new MediaStudioMcpError(
			'tenant_context_required',
			'Media Studio MCP must be bound to exactly one tenant'
		);
	}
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
				tenantScope: 'process-bound',
				storage: { controlPlane: 'canonical-sqlite', duplicateStore: false },
				productionMutations: 'locked',
				tools: {
					media_project_create: 'available',
					media_job_status: 'available',
					media_review_status: 'locked',
					media_receipt_get: 'locked',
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
				tenantRef,
				idempotencyKey: input.idempotencyKey
			};
			const projectId = stableId('media-project', identity);
			const { project, created } = options.store.createProjectIdempotently({
				id: projectId,
				tenantRef,
				name: input.name.trim()
			});
			if (project.tenantRef !== tenantRef || project.name !== input.name.trim()) {
				throw new MediaStudioMcpError(
					'idempotency_conflict',
					'The idempotency key is already bound to different project input'
				);
			}
			const replayed = !created;
			const outputSha = digest({ projectId, tenantRef: project.tenantRef, name: project.name });
			return {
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

		mediaJobStatus(input: { jobId: string }) {
			const job = options.store.getJob(input.jobId);
			if (!job) throw new MediaStudioMcpError('job_not_found', `Job not found: ${input.jobId}`);
			const project = options.store.getProject(job.projectId);
			if (!project) {
				throw new MediaStudioMcpError('project_not_found', `Project not found: ${job.projectId}`);
			}
			assertProjectTenant(project, tenantRef);
			return {
				jobId: job.id,
				projectId: job.projectId,
				state: 'status' in job ? job.status : job.state,
				sourceSha,
				evidencePath: `media-studio://jobs/${job.id}`,
				observedAt: now()
			};
		},

		mediaReviewStatus(input: { jobId: string }): never {
			void input;
			return unavailable('media_review_status');
		},

		mediaReceiptGet(input: { jobId: string; receiptId?: string }): never {
			void input;
			return unavailable('media_receipt_get');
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
