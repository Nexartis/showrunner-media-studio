// SPDX-License-Identifier: MIT
import { z } from 'zod';

const RuntimeSchema = z.object({
	ENVIRONMENT: z.enum(['local', 'feature', 'dev', 'prod']).default('local'),
	MEDIA_STUDIO_RUNTIME: z.enum(['local', 'cloudflare']).default('local'),
	SITE_NAME: z.string().min(1).default('Showrunner Media Studio'),
	VITE_BASE_URL: z.string().url(),
	SENTINEL_API_URL: z.string().url(),
	RIC_GATEWAY_URL: z.string().url(),
	KRAKEN_URL: z.string().url(),
	KRAKEN_API_URL: z.string().url(),
	KRAKEN_APP_ID: z.string().min(1),
	MAX_DAILY_SPEND_USD: z.coerce.number().min(0).default(0)
});

export type RuntimeConfig = z.infer<typeof RuntimeSchema>;

export function parseRuntimeConfig(source: Record<string, unknown>): RuntimeConfig {
	return RuntimeSchema.parse(source);
}

export function isLocalRuntime(source: Record<string, unknown>): boolean {
	const runtime = (source.MEDIA_STUDIO_RUNTIME as string) ?? 'local';
	const env = (source.ENVIRONMENT as string) ?? 'local';
	return runtime === 'local' && env === 'local';
}

/** Explicit optional exports must not erase real platform bindings with undefined. */
export function mergeDefinedRuntimeEnv(
	platform: Readonly<Record<string, unknown>>,
	overrides: Readonly<Record<string, unknown>>
): Record<string, unknown> {
	return {
		...platform,
		...Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined))
	};
}
