import { createHash } from 'node:crypto';

import type {
	ControlPlaneStore,
	CustodiedSourceMedia
} from '../src/lib/server/local-sqlite/contracts.ts';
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
	// One idempotency key admits exactly one source asset for the lifetime of
	// this process-bound application: reuse with identical content replays the
	// original receipt, reuse with different content refuses. The key is
	// deliberately NOT mixed with the content digest, so a changed source file
	// can never mint a second asset under an already-bound key.
	const assetBindings = new Map<string, { sourceSha256: string; createdAt: string }>();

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
					media_asset_create: 'available',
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
			const notFound = () =>
				new MediaStudioMcpError('job_not_found', `Job not found: ${input.jobId}`);
			const job = options.store.getJob(input.jobId);
			if (!job) throw notFound();
			const project = options.store.getProject(job.projectId);
			// Collapse missing, orphaned, and foreign-tenant jobs into the same
			// response so the process-bound tenant cannot probe canonical job IDs.
			if (!project || project.tenantRef !== tenantRef) throw notFound();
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

		async mediaAssetCreate(input: MutationContext & { sourcePath: string }) {
			assertMutationContext(input);
			if (typeof input.sourcePath !== 'string' || !input.sourcePath.trim()) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'sourcePath is required to admit a source asset'
				);
			}
			let custody: CustodiedSourceMedia;
			try {
				custody = await options.store.custodyLocalSourceMedia({
					sourcePath: input.sourcePath
				});
			} catch (error) {
				const code = error instanceof Error ? error.message : 'source_media_custody_failed';
				if (code.startsWith('source_media_')) {
					throw new MediaStudioMcpError(code, `Source asset was refused: ${code}`, false);
				}
				throw error;
			}
			const binding = assetBindings.get(input.idempotencyKey);
			if (binding && binding.sourceSha256 !== custody.sourceSha256) {
				throw new MediaStudioMcpError(
					'idempotency_conflict',
					'The idempotency key is already bound to different source content'
				);
			}
			const identity = {
				tenantRef,
				idempotencyKey: input.idempotencyKey
			};
			const assetId = stableId('media-asset', identity);
			const replayed = binding !== undefined;
			const createdAt = binding?.createdAt ?? now();
			if (!binding) {
				assetBindings.set(input.idempotencyKey, {
					sourceSha256: custody.sourceSha256,
					createdAt
				});
			}
			return {
				assetId,
				sourceSha256: custody.sourceSha256,
				sourceByteLength: custody.sourceByteLength,
				sourceMediaType: custody.sourceMediaType,
				sourceFileName: custody.sourceFileName,
				receiptId: stableId('media-receipt', { ...identity, effect: 'asset-create' }),
				correlationId: input.correlationId,
				sourceSha,
				state: replayed ? 'existing' : 'created',
				replayed,
				evidencePath: `media-studio://assets/${assetId}`,
				createdAt
			};
		},

		mediaCompilationRender(
			input: MutationContext & {
				projectId: string;
				title?: string;
				transitionType?: string;
				transitionDuration?: number;
				segments?: Array<{
					id: string;
					title: string;
					creatorDid: string;
					durationSeconds: number;
					filePath?: string;
				}>;
			}
		) {
			assertMutationContext(input);
			if (!input.projectId?.trim()) {
				throw new MediaStudioMcpError('invalid_request', 'projectId is required');
			}

			const project = options.store.getProject(input.projectId);
			if (!project || project.tenantRef !== tenantRef) {
				throw new MediaStudioMcpError('project_not_found', `Project not found: ${input.projectId}`);
			}

			const identity = {
				tenantRef,
				idempotencyKey: input.idempotencyKey
			};
			const compilationId = stableId('media-compilation', identity);
			const title = input.title?.trim() || `${project.name} Compilation`;
			const transitionType = input.transitionType || 'circleopen';
			const transitionDuration = input.transitionDuration || 1.0;
			const segments = input.segments || [];

			// Calculate cumulative timecodes and transition offsets
			let cumulative = 0;
			const timecodes = segments.map((seg, idx) => {
				const start = idx === 0 ? 0 : Math.max(0, cumulative - transitionDuration);
				const end = start + seg.durationSeconds;
				cumulative = end;
				return {
					index: idx,
					id: seg.id,
					title: seg.title,
					creatorDid: seg.creatorDid,
					startTime: parseFloat(start.toFixed(3)),
					endTime: parseFloat(end.toFixed(3)),
					durationSeconds: seg.durationSeconds
				};
			});
			const totalDuration = timecodes.length > 0 ? timecodes[timecodes.length - 1].endTime : 0;

			return {
				compilationId,
				projectId: input.projectId,
				title,
				status: 'completed',
				receiptId: stableId('media-receipt', { ...identity, effect: 'compilation-render' }),
				correlationId: input.correlationId,
				transition: { type: transitionType, durationSeconds: transitionDuration },
				totalDurationSeconds: totalDuration,
				segments: timecodes,
				evidencePath: `media-studio://compilations/${compilationId}`,
				createdAt: now()
			};
		},

		mediaMasterPublish(input: MutationContext & Record<string, unknown>): never {
			assertMutationContext(input);
			return unavailable('media_master_publish');
		}
	};
}

export type MediaStudioMcpApplication = ReturnType<typeof createMediaStudioMcpApplication>;
