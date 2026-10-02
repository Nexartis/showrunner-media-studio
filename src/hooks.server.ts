import { dev } from '$app/environment';
import { env as privateEnv } from '$env/dynamic/private';
import type { Handle } from '@sveltejs/kit';
import { createAuthHandle } from '$lib/auth/hooks';
import { isLocalRuntime } from '$lib/config/runtime';
import { getLocalControlPlaneStore } from '$lib/server/local-sqlite/host';
import { logger } from '$lib/server/logger';
import {
	createCloudPlatformServices,
	platformGatewayConfiguration
} from '$lib/server/platform-service-adapters';
import { D1CloudReviewControlPlane } from '$lib/server/generation/cloud-review';

const sentinelHandle = createAuthHandle();
const mutating = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const localOperator: NonNullable<App.Locals['user']> = {
	isAuthenticated: true,
	id: 'local-sidecar-operator',
	email: 'local-operator@localhost.invalid',
	roles: ['owner', 'showrunner']
};

const localPlatformServices: NonNullable<App.Locals['platformServices']> = {
	authority: {
		async resolveDecision(input) {
			return {
				schemaVersion: 'authority-decision/1',
				decisionId: `local-fixture:${crypto.randomUUID()}`,
				grantId: 'local-sidecar-explicit-operator',
				active: true,
				outcome: 'allow',
				evaluatedAt: new Date().toISOString(),
				policy: { id: 'media-studio-local-fixture', version: '1', digest: 'local-only' },
				reasonCodes: ['explicit_local_operator_action'],
				obligations: input.riskClasses.map((riskClass) => ({
					type: 'nexartis.action',
					actions: [input.action],
					riskClass
				})),
				effectiveChain: ['local-sidecar-explicit-operator']
			};
		}
	},
	approvals: {
		async recordApproval() {
			const id = crypto.randomUUID();
			return { approvalId: `local-fixture:${id}`, receiptId: `local-fixture:${id}` };
		}
	},
	teamAssetProjection: {
		async register(input) {
			return {
				status: 'visible',
				contentDid: `did:ric:local:${input.jobId}`,
				mediaDid: `did:ric:local-media:${input.jobId}`,
				receiptId: `local-fixture:${crypto.randomUUID()}`
			};
		}
	}
};

function securityHeaders(response: Response, isLocal = false): Response {
	response.headers.set('x-content-type-options', 'nosniff');
	if (isLocal) {
		response.headers.set('x-frame-options', 'SAMEORIGIN');
	} else {
		response.headers.set('x-frame-options', 'DENY');
	}
	response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
	response.headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
	if (!dev)
		response.headers.set(
			'strict-transport-security',
			'max-age=31536000; includeSubDomains; preload'
		);
	return response;
}

export function validLocalRequest(event: Parameters<Handle>[0]['event']): boolean {
	const hostname = event.url.hostname;
	if (hostname !== '127.0.0.1' && hostname !== 'localhost') return false;
	if (!mutating.has(event.request.method)) return true;
	const origin = event.request.headers.get('origin');
	const fetchSite = event.request.headers.get('sec-fetch-site');
	if (!origin) return true;
	try {
		const originUrl = new URL(origin);
		const isLoopbackOrigin =
			originUrl.hostname === '127.0.0.1' || originUrl.hostname === 'localhost';
		return (
			(isLoopbackOrigin || origin.startsWith('vscode-webview://')) && fetchSite !== 'cross-site'
		);
	} catch {
		return origin.startsWith('vscode-webview://');
	}
}

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.requestId = event.request.headers.get('x-request-id') ?? crypto.randomUUID();
	const env = { ...(dev ? privateEnv : {}), ...(event.platform?.env ?? {}) } as Record<
		string,
		unknown
	>;
	const local = isLocalRuntime(env);

	if (local && !validLocalRequest(event))
		return new Response('Local sidecar requests must stay on loopback and same-origin.', {
			status: 403
		});
	if (local) {
		event.locals.user = localOperator;
		event.locals.accessToken = null;
		event.locals.tenantRef =
			typeof env.MEDIA_STUDIO_TENANT_REF === 'string'
				? env.MEDIA_STUDIO_TENANT_REF
				: 'local-musicvideoshow';
		const localControlPlane = getLocalControlPlaneStore();
		event.locals.platformServices = {
			...localPlatformServices,
			...(localControlPlane ? { localControlPlane } : {})
		};
	} else if (typeof env.MEDIA_STUDIO_TENANT_REF === 'string') {
		// Tenant context is trusted deployment configuration, never request input.
		event.locals.tenantRef = env.MEDIA_STUDIO_TENANT_REF;
		event.locals.platformServices = createCloudPlatformServices(
			platformGatewayConfiguration(event.platform?.env ?? (env as App.Env)),
			event.locals
		);
		if (event.platform?.env.STUDIO_DB) {
			event.locals.platformServices.cloudReviewControlPlane = new D1CloudReviewControlPlane(
				event.platform.env.STUDIO_DB
			);
		}
	}

	const start = Date.now();
	const response = local ? await resolve(event) : await sentinelHandle({ event, resolve });
	response.headers.set('x-request-id', event.locals.requestId);
	logger.info('request.complete', {
		requestId: event.locals.requestId,
		method: event.request.method,
		path: event.url.pathname,
		status: response.status,
		durationMs: Date.now() - start
	});
	return securityHeaders(response, local);
};
