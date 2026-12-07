// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

const payload = z.record(z.string(), z.unknown());
const toolCallStatus = z
	.enum(['proposed', 'running', 'completed'])
	.refine((status) => status !== 'completed', 'tool_completion_unverified');
export const directorReplySchema = z.object({
	ok: z.literal(true),
	reply: z.string().min(1),
	action: z.object({ type: z.string().min(1), payload: payload.optional() }).nullish(),
	layer1: z.string().optional(),
	layer2: z
		.object({
			action: z.string().optional(),
			payload: payload.optional(),
			tool: z.string().optional(),
			stateSnapshot: payload.optional()
		})
		.optional(),
	layer3: z
		.object({
			requestId: z.string().optional(),
			timestamp: z.string().optional(),
			agentId: z.string().optional(),
			trustTier: z.string().optional(),
			executionLatencyMs: z.number().nonnegative().optional()
		})
		.optional(),
	requestId: z.string().optional(),
	kymIdentity: z
		.object({
			agentId: z.string().optional(),
			role: z.string().optional(),
			trustTier: z.string().optional(),
			authorityScope: z.array(z.string()).optional()
		})
		.optional(),
	toolCall: z.object({ name: z.string(), args: payload, status: toolCallStatus }).nullish(),
	picker: z
		.object({
			question: z.string(),
			options: z.array(z.object({ id: z.string(), label: z.string(), description: z.string() }))
		})
		.nullish()
});
export type DirectorReply = z.infer<typeof directorReplySchema>;

/** Reject transport and contract failures before the canvas receives any action. */
export async function readDirectorReply(response: Response): Promise<DirectorReply> {
	if (!response.ok) throw new Error(`director_http_${response.status}`);
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw new Error('director_invalid_json');
	}
	const parsed = directorReplySchema.safeParse(body);
	if (!parsed.success) throw new Error('director_invalid_reply');
	return parsed.data;
}
