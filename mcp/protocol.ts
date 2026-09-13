import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
	type CallToolResult,
	type Tool
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import {
	MediaStudioMcpError,
	type MediaStudioMcpApplication,
	type MutationContext
} from './media-studio.ts';

interface SourceBoundTool {
	name: string;
	description: string;
	inputSchema: Tool['inputSchema'];
	parseAndInvoke(input: unknown): Promise<unknown>;
}

function defineTool<Schema extends z.ZodType>(
	name: string,
	description: string,
	schema: Schema,
	handler: (input: z.output<Schema>) => unknown
): SourceBoundTool {
	return {
		name,
		description,
		inputSchema: z.toJSONSchema(schema) as Tool['inputSchema'],
		async parseAndInvoke(input) {
			const parsed = await schema.safeParseAsync(input ?? {});
			if (!parsed.success) {
				throw new MediaStudioMcpError(
					'invalid_request',
					`Input validation error: ${z.prettifyError(parsed.error)}`
				);
			}
			return handler(parsed.data);
		}
	};
}

function sourceBoundError(sourceSha: string, error: unknown): CallToolResult {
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
				type: 'text',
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

export function createMediaStudioMcpServer(options: {
	application: MediaStudioMcpApplication;
	sourceSha: string;
}) {
	const mutationContext = {
		idempotencyKey: z.string().min(1).max(200),
		correlationId: z.string().min(1).max(200),
		expectedProjectRevision: z.number().int().nonnegative().optional()
	};
	const tools = [
		defineTool(
			'media_capabilities_get',
			'Return installed Media Studio production adapters, locks, and the exact source commit. Never returns secrets.',
			z.object({}),
			() => options.application.mediaCapabilitiesGet()
		),
		defineTool(
			'media_project_create',
			'Create or replay one creative project in the process-bound tenant using the canonical Studio control plane.',
			z.object({ ...mutationContext, name: z.string().min(1).max(200) }),
			(input) => options.application.mediaProjectCreate(input)
		),
		defineTool(
			'media_job_status',
			'Read one durable production generation or finishing job in the process-bound tenant.',
			z.object({ jobId: z.string().min(1).max(200) }),
			(input) => options.application.mediaJobStatus(input)
		),
		defineTool(
			'media_review_status',
			'Read digest-bound quality, approval, and RIC handoff evidence. Fails closed until the production review adapter is bound.',
			z.object({ jobId: z.string().min(1).max(200) }),
			(input) => options.application.mediaReviewStatus(input)
		),
		defineTool(
			'media_receipt_get',
			'Read approval and RIC handoff receipts. Fails closed until the production receipt adapter is bound.',
			z.object({
				jobId: z.string().min(1).max(200),
				receiptId: z.string().min(1).max(200).optional()
			}),
			(input) => options.application.mediaReceiptGet(input)
		),
		...(
			[
				[
					'media_asset_create',
					'Admit or generate a rights-cleared source asset. Fails closed until the live provider port is bound.',
					(input: MutationContext & Record<string, unknown>) =>
						options.application.mediaAssetCreate(input)
				],
				[
					'media_compilation_render',
					'Run deterministic bumper, brand, label, caption, and compilation finishing. Fails closed until the durable render port is bound.',
					(input: MutationContext & Record<string, unknown>) =>
						options.application.mediaCompilationRender(input)
				],
				[
					'media_master_publish',
					'Publish an approved immutable master through RIC. Fails closed until live authority and publish ports are bound.',
					(input: MutationContext & Record<string, unknown>) =>
						options.application.mediaMasterPublish(input)
				]
			] as const
		).map(([name, description, handler]) =>
			defineTool(
				name,
				description,
				z.object({ ...mutationContext, projectId: z.string().min(1).max(200) }),
				handler
			)
		)
	];
	const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
	const server = new Server(
		{ name: 'musicvideoshow-media-studio', version: '1.0.0' },
		{ capabilities: { tools: {} } }
	);

	server.setRequestHandler(ListToolsRequestSchema, () => ({
		tools: tools.map(({ name, description, inputSchema }) => ({
			name,
			description,
			inputSchema
		}))
	}));
	server.setRequestHandler(CallToolRequestSchema, async (request) => {
		try {
			if (request.params.task) {
				throw new MediaStudioMcpError(
					'invalid_request',
					'Task-augmented tool calls are not supported'
				);
			}
			const tool = toolsByName.get(request.params.name);
			if (!tool) {
				throw new MediaStudioMcpError('invalid_request', `Tool not found: ${request.params.name}`);
			}
			const payload = await tool.parseAndInvoke(request.params.arguments);
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							ok: true,
							sourceSha: options.sourceSha,
							...(payload as Record<string, unknown>)
						})
					}
				]
			};
		} catch (error) {
			return sourceBoundError(options.sourceSha, error);
		}
	});

	return server;
}
