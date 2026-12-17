// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const PROTOCOL = 'gen-ai-sse/v1';
const HEADER = 'X-Gen-AI-Stream-Protocol';
const PREFIX = '/api/gen-ai/v1';
export const GATEWAY_PROFILE = '.env.nexartis-codrive';
const schema = z.object({
	GEN_AI_GATEWAY_URL: z.string().trim().url(),
	GEN_AI_API_TOKEN: z
		.string()
		.trim()
		.min(12)
		.max(4096)
		.regex(/^[!-~]+$/),
	GEN_AI_GATEWAY_ID: z
		.string()
		.trim()
		.regex(/^[a-z0-9-]{1,64}$/)
		.refine((id) => id !== 'default'),
	GEN_AI_GATEWAY_MODEL: z
		.string()
		.trim()
		.regex(/^@cf\/[a-zA-Z0-9._/-]{1,160}$/),
	GEN_AI_TENANT_ID: z.string().trim().min(1).max(128)
});

export type GatewayProfile = z.infer<typeof schema>;
type Configuration =
	{ profile: GatewayProfile; error?: never } | { profile?: never; error: string };
export type GatewayMessage = { role: 'system' | 'user' | 'assistant'; content: string };

// Resolve the whole profile from ONE authority. Never combine a stored bearer with an
// endpoint override, accept connection settings from a browser, or follow redirects.
export function gatewayConfiguration(
	env: Record<string, unknown>,
	dir?: string
): Configuration | null {
	const values = Object.keys(schema.shape).some((key) => Boolean(env[key])) ? env : process.env;
	let source: unknown = values;
	if (!Object.keys(schema.shape).some((key) => Boolean(values[key]))) {
		const file = dir && join(dir, GATEWAY_PROFILE);
		if (!file || !existsSync(file)) return null;
		try {
			const stat = lstatSync(file);
			if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
				return { error: 'The Nexartis profile must be a private file readable only by its owner.' };
			}
			source = JSON.parse(readFileSync(file, 'utf8'));
		} catch {
			return {
				error: 'The Nexartis gateway profile is unreadable. Run Co-Drive provisioning again.'
			};
		}
	}
	const parsed = schema.safeParse(source);
	if (!parsed.success) {
		return {
			error:
				'Check the Nexartis gateway settings for ' +
				parsed.error.issues.map((i) => i.path[0]).join(', ') +
				'.'
		};
	}
	const url = new URL(parsed.data.GEN_AI_GATEWAY_URL);
	const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
	if (
		(url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		!['', PREFIX].includes(url.pathname.replace(/\/$/, ''))
	) {
		return { error: 'Use the HTTPS Nexartis gateway origin, or HTTP on loopback for development.' };
	}
	return { profile: { ...parsed.data, GEN_AI_GATEWAY_URL: url.origin + PREFIX } };
}

export const SETUP_HINT =
	'Nexartis AI Gateway needs provisioning. Run pnpm codrive:provision on this workstation or choose another provider.';

class GatewayError extends Error {}

function requireMatch(condition: unknown): asserts condition {
	if (!condition)
		throw new GatewayError('Nexartis AI Gateway returned an incomplete or incompatible response.');
}

// Hold the bounded result until a clean EOF. Partial deltas must never enter chat history.
async function readBody(response: Response, signal: AbortSignal) {
	requireMatch(response.body);
	const reader = response.body.getReader();
	const cancel = () => void reader.cancel().catch(() => {});
	signal.addEventListener('abort', cancel, { once: true });
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let bytes = 0;
	let body = '';
	try {
		for (;;) {
			signal.throwIfAborted();
			const chunk = await reader.read();
			signal.throwIfAborted();
			if (chunk.done) return body + decoder.decode();
			bytes += chunk.value.byteLength;
			requireMatch(bytes <= 1024 * 1024);
			body += decoder.decode(chunk.value, { stream: true });
		}
	} finally {
		signal.removeEventListener('abort', cancel);
		cancel();
		reader.releaseLock();
	}
}

const terminal = z.object({
	api_version: z.literal('gen-ai-invoke/v1'),
	stream_protocol: z.literal(PROTOCOL),
	invoke_id: z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/),
	outcome: z.literal('completed'),
	model: z.string(),
	gateway_id: z.string(),
	actor: z.object({ tenant_id: z.string() }),
	usage: z
		.object({
			prompt_tokens: z.number().int().nonnegative().optional(),
			completion_tokens: z.number().int().nonnegative().optional(),
			total_tokens: z.number().int().nonnegative().optional()
		})
		.nullable()
});

// gen-ai #23 normalizes provider frames to {response}, {meta}, [DONE], in order.
function completedReply(body: string, profile: GatewayProfile) {
	const events = body.replace(/\r\n?/g, '\n').split('\n\n');
	requireMatch(events.pop() === '');
	let text = '';
	let meta: z.infer<typeof terminal> | undefined;
	let done = false;
	for (const event of events) {
		if (!event) continue;
		const data: string[] = [];
		for (const line of event.split('\n')) {
			if (line.startsWith(':') || !line) continue;
			requireMatch(line.startsWith('data:'));
			data.push(line.slice(5).replace(/^ /, ''));
		}
		if (!data.length) continue;
		requireMatch(!done);
		const payload = data.join('\n');
		if (payload === '[DONE]') {
			requireMatch(meta);
			done = true;
			continue;
		}
		requireMatch(!meta);
		const frame = JSON.parse(payload);
		requireMatch(frame && Object.keys(frame).length === 1);
		if (typeof frame.response === 'string') {
			text += frame.response;
		} else {
			meta = terminal.parse(frame.meta);
			requireMatch(
				meta.model === profile.GEN_AI_GATEWAY_MODEL &&
					meta.gateway_id === profile.GEN_AI_GATEWAY_ID &&
					meta.actor.tenant_id === profile.GEN_AI_TENANT_ID
			);
		}
	}
	requireMatch(
		done &&
			meta &&
			text.trim() &&
			!text.includes(profile.GEN_AI_API_TOKEN) &&
			!meta.invoke_id.includes(profile.GEN_AI_API_TOKEN)
	);
	return { text: text.trim(), invokeId: meta.invoke_id, usage: meta.usage };
}

export async function invokeGateway(
	profile: GatewayProfile,
	messages: GatewayMessage[],
	options: {
		signal?: AbortSignal;
		fetchFn?: typeof fetch;
		maxTokens?: number;
		temperature?: number;
	} = {}
) {
	const timeout = AbortSignal.timeout(90_000);
	const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
	const request = async (path: string, init: RequestInit, headers: Record<string, string>) => {
		signal.throwIfAborted();
		const response = await (options.fetchFn ?? fetch)(profile.GEN_AI_GATEWAY_URL + path, {
			...init,
			signal,
			redirect: 'error',
			cache: 'no-store',
			headers: { ...headers, authorization: 'Bearer ' + profile.GEN_AI_API_TOKEN }
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			throw new GatewayError(
				'Nexartis AI Gateway ' + path + ' failed (HTTP ' + response.status + ').'
			);
		}
		return response;
	};
	try {
		const discovery = await request(
			'/capabilities',
			{ method: 'GET' },
			{ accept: 'application/json' }
		);
		const caps = JSON.parse(await readBody(discovery, signal));
		if (
			caps?.api_version !== 'gen-ai-capabilities/v1' ||
			caps.tenant_id !== profile.GEN_AI_TENANT_ID ||
			!Array.isArray(caps.stream_protocols) ||
			!caps.stream_protocols.includes(PROTOCOL) ||
			caps.strict_stream_model !== profile.GEN_AI_GATEWAY_MODEL
		) {
			throw new GatewayError(
				'Nexartis AI Gateway does not advertise the configured tenant, model and stream protocol.'
			);
		}
		const response = await request(
			'/invoke',
			{
				method: 'POST',
				body: JSON.stringify({
					task: 'text-generation',
					model: profile.GEN_AI_GATEWAY_MODEL,
					stream: true,
					input: { messages },
					options: {
						max_tokens: options.maxTokens ?? 2048,
						temperature: options.temperature ?? 0.2
					}
				})
			},
			{
				accept: 'text/event-stream',
				'content-type': 'application/json',
				'API-Version': 'gen-ai-invoke/v1',
				[HEADER]: PROTOCOL
			}
		);
		if (
			response.headers.get(HEADER) !== PROTOCOL ||
			response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
				'text/event-stream'
		) {
			await response.body?.cancel().catch(() => {});
			throw new GatewayError('Nexartis AI Gateway did not negotiate gen-ai-sse/v1.');
		}
		return completedReply(await readBody(response, signal), profile);
	} catch (error) {
		options.signal?.throwIfAborted();
		if (error instanceof GatewayError) throw error;
		// Do not relay raw network errors, validation details, credentials or upstream bodies.
		throw new GatewayError(
			timeout.aborted
				? 'Nexartis AI Gateway timed out.'
				: 'Nexartis AI Gateway request failed or returned an invalid stream.'
		);
	}
}

export function probeGateway(profile: GatewayProfile, fetchFn?: typeof fetch) {
	return invokeGateway(profile, [{ role: 'user', content: 'Reply with the single word READY.' }], {
		fetchFn,
		maxTokens: 32,
		temperature: 0
	});
}
