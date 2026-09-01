import { createKrakenHandlers } from '@nexartis/kraken-sdk/sveltekit/handlers';
import { json, type RequestHandler } from '@sveltejs/kit';

import {
	platformGuardResponse,
	requireSentinelActor,
	type SentinelPlatformActor
} from '$lib/auth/platform-guards';
import { buildMediaStudioRoomId, KrakenRoomContractError } from '$lib/collaboration';

interface SecretBinding {
	get(): Promise<string | null>;
}

interface KrakenPlatformEnv {
	KRAKEN_TOKEN?: string | SecretBinding;
	KRAKEN_URL?: string;
	KRAKEN_API_URL?: string;
	KRAKEN_APP_ID?: string;
}

interface MediaStudioLocals {
	user?: SentinelPlatformActor | null;
	tenantRef?: string;
}

const HANDLER_REGISTRY_LIMIT = 16;
const handlers = new Map<string, ReturnType<typeof createKrakenHandlers>>();

function resolveEnv(event: { platform?: { env?: unknown } | null }): KrakenPlatformEnv {
	return (event.platform?.env as KrakenPlatformEnv | undefined) ?? {};
}

async function resolveAppKey(event: { platform?: { env?: unknown } | null }): Promise<string> {
	const binding = resolveEnv(event).KRAKEN_TOKEN;
	if (!binding) return '';
	const value = typeof binding === 'string' ? binding : await binding.get();
	return value?.trim() ?? '';
}

function getHandlers(config: {
	appId: string;
	krakenUrl: string;
	krakenApiUrl: string;
	roomId: string;
}) {
	const key = [config.appId, config.krakenUrl, config.krakenApiUrl, config.roomId].join('\u0000');
	let instance = handlers.get(key);
	if (!instance) {
		instance = createKrakenHandlers({
			app_id: config.appId,
			krakenUrl: config.krakenUrl,
			krakenApiUrl: config.krakenApiUrl,
			scope: 'write',
			ttlSeconds: 3600,
			getAppKey: resolveAppKey,
			room: config.roomId
		});
		handlers.set(key, instance);
		while (handlers.size > HANDLER_REGISTRY_LIMIT) {
			const oldest = handlers.keys().next().value;
			if (oldest === undefined) break;
			handlers.delete(oldest);
		}
	}
	return instance;
}

export const GET: RequestHandler = async (event) => {
	try {
		const locals = event.locals as unknown as MediaStudioLocals;
		requireSentinelActor(locals.user);
		if (!locals.tenantRef) {
			return json(
				{
					ok: false,
					error_class: 'tenant_context_required',
					message: 'Tenant context is required'
				},
				{ status: 403 }
			);
		}

		const projectId = event.url.searchParams.get('project')?.trim() ?? '';
		const roomId = buildMediaStudioRoomId(locals.tenantRef, projectId);
		const env = resolveEnv(event);
		if (!env.KRAKEN_URL || !env.KRAKEN_API_URL || !env.KRAKEN_APP_ID) {
			return json(
				{
					ok: false,
					error_class: 'kraken_unconfigured',
					message: 'Kraken collaboration is not configured for this environment'
				},
				{ status: 503 }
			);
		}
		if (!(await resolveAppKey(event))) {
			return json(
				{
					ok: false,
					error_class: 'kraken_unconfigured',
					message: 'Kraken collaboration credentials are not configured'
				},
				{ status: 503 }
			);
		}

		const tokenResponse = await getHandlers({
			appId: env.KRAKEN_APP_ID,
			krakenUrl: env.KRAKEN_URL,
			krakenApiUrl: env.KRAKEN_API_URL,
			roomId
		}).GET(event);
		if (!tokenResponse.ok) return tokenResponse;
		const token = (await tokenResponse.json()) as Record<string, unknown>;
		return json(
			{ ...token, roomId },
			{
				status: tokenResponse.status,
				headers: { 'cache-control': 'no-store, max-age=0' }
			}
		);
	} catch (error) {
		if (error instanceof KrakenRoomContractError) {
			return json(
				{ ok: false, error_class: 'conference_room_required', message: error.message },
				{ status: 400 }
			);
		}
		return platformGuardResponse(error);
	}
};
