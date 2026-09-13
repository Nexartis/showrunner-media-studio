import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { createLocalSqliteControlPlaneStore } from '../src/lib/server/local-sqlite/node.ts';
import { requireSourceSha } from '../src/lib/server/source-version.ts';
import {
	createMediaStudioMcpApplication,
	MediaStudioMcpError,
	type MutationContext
} from './media-studio.ts';

function resolveLocalSourceSha(): string {
	const configuredSourceSha = process.env.MEDIA_STUDIO_SOURCE_SHA
		? requireSourceSha(process.env.MEDIA_STUDIO_SOURCE_SHA)
		: undefined;
	let dirty: string;
	let checkoutSourceSha: string;
	try {
		dirty = execFileSync('git', ['status', '--porcelain'], {
			cwd: process.cwd(),
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
		checkoutSourceSha = requireSourceSha(
			execFileSync('git', ['rev-parse', 'HEAD'], {
				cwd: process.cwd(),
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'ignore']
			})
		);
	} catch {
		if (configuredSourceSha) return configuredSourceSha;
		throw new Error('source_sha_unavailable');
	}
	if (dirty) throw new Error('dirty_worktree_refuses_exact_source');
	if (configuredSourceSha && configuredSourceSha !== checkoutSourceSha) {
		throw new Error('configured_source_sha_mismatch');
	}
	return configuredSourceSha ?? checkoutSourceSha;
}

const sourceSha = resolveLocalSourceSha();

function result<T extends Record<string, unknown>>(handler: (input: T) => unknown) {
	return async (input: T) => {
		try {
			const payload = await handler(input);
			return {
				content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, ...payload }) }]
			};
		} catch (error) {
			const normalized =
				error instanceof MediaStudioMcpError
					? error
					: new MediaStudioMcpError(
							'internal_error',
							error instanceof Error ? error.message : String(error)
						);
			return {
				content: [
					{
						type: 'text' as const,
						text: JSON.stringify({
							ok: false,
							sourceSha,
							error: {
								code: normalized.code,
								message: normalized.message,
								retryable: normalized.retryable
							}
						})
					}
				],
				isError: true
			};
		}
	};
}

const root = process.cwd();
const tenantRef = process.env.MEDIA_STUDIO_TENANT_REF?.trim();
if (!tenantRef) throw new Error('tenant_context_required');
const store = createLocalSqliteControlPlaneStore({
	path: process.env.MEDIA_STUDIO_DB_PATH ?? resolve(root, '.media-studio/control-plane.db'),
	artifactRoot: process.env.MEDIA_STUDIO_ARTIFACT_ROOT ?? resolve(root, '.media-studio/artifacts')
});
const application = createMediaStudioMcpApplication({
	store,
	sourceSha,
	tenantRef
});
const server = new McpServer({ name: 'musicvideoshow-media-studio', version: '1.0.0' });

const mutationContext = {
	idempotencyKey: z.string().min(1).max(200),
	correlationId: z.string().min(1).max(200),
	expectedProjectRevision: z.number().int().nonnegative().optional()
};

server.registerTool(
	'media_capabilities_get',
	{
		description:
			'Return installed Media Studio production adapters, locks, and the exact source commit. Never returns secrets.',
		inputSchema: {}
	},
	result(() => application.mediaCapabilitiesGet())
);

server.registerTool(
	'media_project_create',
	{
		description:
			'Create or replay one creative project in the process-bound tenant using the canonical Studio control plane.',
		inputSchema: { ...mutationContext, name: z.string().min(1).max(200) }
	},
	result((input) => application.mediaProjectCreate(input))
);

server.registerTool(
	'media_job_status',
	{
		description:
			'Read one durable production generation or finishing job in the process-bound tenant.',
		inputSchema: { jobId: z.string().min(1).max(200) }
	},
	result((input) => application.mediaJobStatus(input))
);

server.registerTool(
	'media_review_status',
	{
		description:
			'Read digest-bound quality, approval, and RIC handoff evidence. Fails closed until the production review adapter is bound.',
		inputSchema: { jobId: z.string().min(1).max(200) }
	},
	result((input) => application.mediaReviewStatus(input))
);

server.registerTool(
	'media_receipt_get',
	{
		description:
			'Read approval and RIC handoff receipts. Fails closed until the production receipt adapter is bound.',
		inputSchema: {
			jobId: z.string().min(1).max(200),
			receiptId: z.string().min(1).max(200).optional()
		}
	},
	result((input) => application.mediaReceiptGet(input))
);

function registerLockedMutation(
	name: 'media_asset_create' | 'media_compilation_render' | 'media_master_publish',
	description: string,
	handler: (input: MutationContext & Record<string, unknown>) => never
) {
	server.registerTool(
		name,
		{
			description,
			inputSchema: { ...mutationContext, projectId: z.string().min(1).max(200) }
		},
		result(handler)
	);
}

registerLockedMutation(
	'media_asset_create',
	'Admit or generate a rights-cleared source asset. Fails closed until the live provider port is bound.',
	(input) => application.mediaAssetCreate(input)
);
registerLockedMutation(
	'media_compilation_render',
	'Run deterministic bumper, brand, label, caption, and compilation finishing. Fails closed until the durable render port is bound.',
	(input) => application.mediaCompilationRender(input)
);
registerLockedMutation(
	'media_master_publish',
	'Publish an approved immutable master through RIC. Fails closed until live authority and publish ports are bound.',
	(input) => application.mediaMasterPublish(input)
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
	process.once(signal, () => {
		store.close();
		process.exit(0);
	});
}

await server.connect(new StdioServerTransport());
