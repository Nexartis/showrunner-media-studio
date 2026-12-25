// SPDX-License-Identifier: MIT
import { building, dev } from '$app/env';
import * as privateEnv from '$app/env/private';
import type { Handle } from '@sveltejs/kit/hooks';
import { createAuthHandle } from '$lib/auth/hooks';
import { isLocalRuntime, mergeDefinedRuntimeEnv } from '$lib/config/runtime';
import { getLocalControlPlaneStore } from '$lib/server/local-sqlite/host';
import { desktopRequestBody } from '$lib/server/local-request-guard';
import { logger } from '$lib/server/logger';
import { deploymentCsp } from '$lib/server/studio-csp';
import {
	STUDIO_ENV_COOKIE,
	isStudioEnvError,
	resolveDeploymentEnv,
	resolveRemotePlane,
	resolveSelectedEnv,
	type RemotePlane,
	type StudioEnv
} from '$lib/server/studio-env';
import {
	createCloudPlatformServices,
	platformGatewayConfiguration
} from '$lib/server/platform-service-adapters';
import { D1CloudReviewControlPlane } from '$lib/server/generation/cloud-review';
import { readPlatformBindings } from '$studio/platform-bindings';
import { attachPlatformBindings } from '$lib/server/platform-bindings';

// Storage settings remain reachable if the selected volume is disconnected.
let mediaReady: ((options?: { readOnly?: boolean }) => Promise<boolean>) | undefined;
let dataStoreHooks:
	| {
			getSnapshot: () => import('$lib/server/data-store-manager').DataStoreSnapshot;
			requestRecovery: () => void;
	  }
	| undefined;
// The shipped desktop runtime has no Vite dev server, and the dev plugin is the
// only other place that wires the local control plane. Initialise it here when
// the desktop shell asks for it, BEFORE any request can reach a local route.
// `building` is a compile-time constant, so the Workers build never evaluates
// this branch; the desktop shell sets MEDIA_STUDIO_DESKTOP_RUNTIME=1.
if (!building && privateEnv.MEDIA_STUDIO_DESKTOP_RUNTIME === '1') {
	const { ensureLocalControlPlaneRuntime } = await import('$lib/server/local-sqlite/runtime-host');
	const { workingStorageAvailableCached, workingStorageReadGraceAvailable } = await import(
		'$lib/server/working-storage'
	);
	const { getDataStoreManager } = await import('$lib/server/data-store-manager');
	const dataStore = getDataStoreManager();
	dataStoreHooks = {
		getSnapshot: () => dataStore.getSnapshot(),
		requestRecovery: () => dataStore.requestRecovery()
	};
	let started = false;
	const bootstrapRuntime = async () => {
		if (started) return;
		ensureLocalControlPlaneRuntime();
		started = true;
		if (process.platform === 'linux') {
			void import('$lib/server/linux-hw-probe')
				.then(({ warmLinuxHardwareAccelerationProbe }) => warmLinuxHardwareAccelerationProbe())
				.catch(() => undefined);
		}
		const { ensureShowrunnerAutopilotStarted } = await import('$lib/server/showrunner-autopilot');
		ensureShowrunnerAutopilotStarted();
		const autopilotDisabled =
			(privateEnv as Record<string, string | undefined>).MEDIA_STUDIO_DISABLE_AUTOPILOT === '1' ||
			process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1';
		if (!autopilotDisabled) {
			const repairTimer = setTimeout(() => {
				void (async () => {
					try {
						const [sessionMod, repairMod] = await Promise.all([
							import('$lib/server/local-showrunner-session'),
							import('$lib/server/catalog-self-repair')
						]);
						const stored = sessionMod.readStoredDesktopSession();
						if (stored?.showrunnerBaseUrl) {
							const ensured = await sessionMod
								.ensureFreshDesktopSession({ session: stored, minTtlSeconds: 300 })
								.catch(() => null);
							const active = ensured && ensured.ok ? ensured.session : stored;
							await sessionMod.hydrateLegacyDesktopSessionDid({ session: active }).catch(() => null);
						}
						const outDir = repairMod.resolveShowCompilerOutDir({
							...privateEnv,
							...process.env
						});
						if (!repairMod.inspectCatalogHealth(outDir).needsRepair) return;
						const res = await repairMod.repairCanonicalDids({
							outDir,
							minIntervalMs: 10 * 60_000
						});
						if (
							res.catalogUpgraded > 0 ||
							res.libraryIndexUpgraded > 0 ||
							res.libraryIndexDeduplicated > 0 ||
							res.needsReconnect
						) {
							logger.info('startup catalog self-repair completed', {
								catalogUpgraded: res.catalogUpgraded,
								contentDidsUpgraded: res.contentDidsUpgraded,
								mediaDidsUpgraded: res.mediaDidsUpgraded,
								creatorDidsBackfilled: res.creatorDidsBackfilled,
								libraryIndexUpgraded: res.libraryIndexUpgraded,
								libraryIndexDeduplicated: res.libraryIndexDeduplicated,
								needsReconnect: res.needsReconnect
							});
						}
					} catch (error) {
						logger.warn('startup catalog self-repair skipped', {
							reason: error instanceof Error ? error.message : String(error)
						});
					}
				})();
			}, 3_000);
			repairTimer.unref?.();
		}
	};
	mediaReady = async (options?: { readOnly?: boolean }) => {
		const ok = options?.readOnly
			? await workingStorageReadGraceAvailable(6_000, 15_000)
			: await workingStorageAvailableCached(6_000);
		if (!ok) return false;
		await bootstrapRuntime();
		return true;
	};
	dataStore.start();
	dataStore.subscribe((snap) => {
		if (snap.online && !started) {
			void bootstrapRuntime();
		}
	});
	const bootOnline = await mediaReady();
	if (!bootOnline) {
		// Kick off non-blocking SMB auto-reconnect & backoff supervision immediately on boot.
		void dataStore.ensureOnline({ allowAutoMount: true });
	}
	try {
		const { getOrCreateAgentOsToken } = await import('$lib/server/agent-os/session-hub');
		getOrCreateAgentOsToken();
	} catch {
		// Best-effort eager token bootstrap
	}
}

const mutating = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/**
 * VS Code webview origins are `vscode-webview://<uuid>` (one per webview, not
 * a predictable host). Match the exact origin shape and, when an operator
 * configures them, only the explicitly allowed origins — never a prefix.
 */
const VSCODE_WEBVIEW_ORIGIN =
	/^vscode-webview:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function configuredWebviewOrigins(runtimeEnv: Record<string, unknown>): Set<string> {
	const raw =
		typeof runtimeEnv.MEDIA_STUDIO_WEBVIEW_ORIGINS === 'string'
			? runtimeEnv.MEDIA_STUDIO_WEBVIEW_ORIGINS
			: typeof privateEnv.MEDIA_STUDIO_WEBVIEW_ORIGINS === 'string'
				? privateEnv.MEDIA_STUDIO_WEBVIEW_ORIGINS
				: '';
	return new Set(
		raw
			.split(',')
			.map((origin) => origin.trim().toLowerCase().replace(/\/$/u, ''))
			.filter(Boolean)
	);
}

function webviewOrigin(originUrl: URL): string {
	return `${originUrl.protocol}//${originUrl.host}`.toLowerCase();
}

function isLoopbackHostname(hostname: string): boolean {
	const host = hostname.toLowerCase();
	return host === '127.0.0.1' || host === 'localhost';
}
const localOperator: NonNullable<App.Locals['user']> = {
	isAuthenticated: true,
	id: 'local-sidecar-operator',
	email: 'local-operator@localhost.invalid',
	roles: ['owner', 'showrunner'],
	platformAdmin: false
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
				contentDid: `did:webvh:local-did.ocmeregistry.com:content:${input.jobId}`,
				mediaDid: `did:webvh:local-did.ocmeregistry.com:media:${input.jobId}`,
				receiptId: `local-fixture:${crypto.randomUUID()}`
			};
		}
	}
};

function securityHeaders(response: Response, isLocal = false, pathname = ''): Response {
	response.headers.set('x-content-type-options', 'nosniff');
	if (pathname === '/oauth/authorize') {
		response.headers.set('x-frame-options', 'DENY');
		const existingCsp = response.headers.get('content-security-policy');
		if (existingCsp) {
			response.headers.set(
				'content-security-policy',
				existingCsp.includes('frame-ancestors')
					? existingCsp.replace(/frame-ancestors[^;]*/iu, "frame-ancestors 'none'")
					: `${existingCsp}; frame-ancestors 'none'`
			);
		} else {
			response.headers.set('content-security-policy', "frame-ancestors 'none'");
		}
	} else if (isLocal) {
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

export function validLocalRequest(
	event: Parameters<Handle>[0]['event'],
	runtimeEnv: Record<string, unknown> = {}
): boolean {
	const hostname = event.url.hostname;
	if (!isLoopbackHostname(hostname)) return false;
	// F-02: Validate raw HTTP Host header even when adapter-node ORIGIN env is set
	// (prevents DNS rebinding against 127.0.0.1:5191).
	const rawHost = event.request.headers.get('host');
	if (rawHost) {
		try {
			const parsedHost = new URL(`http://${rawHost}`);
			if (
				parsedHost.username ||
				parsedHost.password ||
				parsedHost.pathname !== '/' ||
				parsedHost.search ||
				parsedHost.hash ||
				!isLoopbackHostname(parsedHost.hostname)
			) {
				return false;
			}
		} catch {
			return false;
		}
	}
	const fetchSite = event.request.headers.get('sec-fetch-site')?.trim().toLowerCase() ?? '';
	if (fetchSite === 'cross-site') {
		const fetchMode = event.request.headers.get('sec-fetch-mode')?.trim().toLowerCase() ?? '';
		const fetchDest = event.request.headers.get('sec-fetch-dest')?.trim().toLowerCase() ?? '';
		const isTopLevelDocNav =
			event.request.method === 'GET' &&
			fetchMode === 'navigate' &&
			fetchDest === 'document' &&
			!event.url.pathname.startsWith('/api/');
		if (!isTopLevelDocNav) {
			return false;
		}
	}
	if (!mutating.has(event.request.method)) return true;
	const origin = event.request.headers.get('origin');
	// A mutating loopback request must carry an Origin, or prove same-origin
	// with the browser-controlled Sec-Fetch-Site header. Requests with neither
	// (a bare curl/script) are refused rather than assumed safe — EXCEPT:
	//  - `/api/mcp` (enforces OAuth 2.1 / machine Bearer auth inside the handler
	//    and returns RFC 9728 `401` + `WWW-Authenticate` when unauthenticated)
	//  - `/api/oauth/register`, `/api/oauth/token`, `/api/oauth/revoke`
	//    (RFC 7591 / OAuth 2.1 PKCE / RFC 7009 endpoints invoked by native MCP
	//    hosts without a browser Origin). Note `/api/oauth/authorize` stays
	//    strictly same-origin browser-only.
	if (
		event.url.pathname === '/api/mcp' ||
		event.url.pathname === '/api/oauth/register' ||
		event.url.pathname === '/api/oauth/token' ||
		event.url.pathname === '/api/oauth/revoke'
	) {
		if (!origin) return true;
		// When a browser Origin IS present on MCP/OAuth protocol routes, require exact same-origin
		try {
			const o = new URL(origin);
			if (o.username || o.password) return false;
			if (o.pathname !== '/' && o.pathname !== '') return false;
			const httpProto = o.protocol === 'http:' || o.protocol === 'https:';
			return (
				httpProto && isLoopbackHostname(o.hostname) && webviewOrigin(o) === webviewOrigin(event.url)
			);
		} catch {
			return false;
		}
	}
	if (!origin) {
		if (fetchSite === 'same-origin') return true;
		return false;
	}
	if (fetchSite === 'cross-site') return false;
	let originUrl: URL;
	try {
		originUrl = new URL(origin);
	} catch {
		return false;
	}
	// An Origin header is a scheme + host + port only. `http://evil@host` and
	// `http://host/path` parse to a matching `.origin`, so refuse userinfo and
	// any path before comparing. `vscode-webview://<uuid>` carries an empty
	// pathname; a bare `/` is the normalised form.
	if (originUrl.username || originUrl.password) return false;
	if (originUrl.pathname !== '/' && originUrl.pathname !== '') return false;
	const exactOrigin = webviewOrigin(originUrl);
	const loopbackOrigin = isLoopbackHostname(originUrl.hostname);
	const httpOrigin = originUrl.protocol === 'http:' || originUrl.protocol === 'https:';
	// A loopback origin is only ever http(s); another scheme on loopback is
	// refused even if an operator configured it.
	if (loopbackOrigin && !httpOrigin) return false;
	const configured = configuredWebviewOrigins(runtimeEnv);
	// An operator-configured origin is an explicit decision, but it is exact:
	// never a hostname, port, or scheme approximation.
	if (configured.has(exactOrigin)) return true;
	if (httpOrigin) {
		// A loopback HTTP origin is trusted only when it is the EXACT origin
		// serving this request — scheme, host, and port all match. Accepting a
		// loopback hostname alone let http://localhost:3000 and non-http schemes
		// drive mutating routes.
		return loopbackOrigin && exactOrigin === webviewOrigin(event.url);
	}
	// With an allowlist configured the GUID fallback is closed: only the exact
	// members accepted above may pass.
	if (configured.size > 0) return false;
	if (originUrl.protocol !== 'vscode-webview:') return false;
	// No allowlist configured: accept only a well-formed GUID origin and only
	// with same-origin fetch metadata. Prefix matches (vscode-webview://evil)
	// and arbitrary hosts are never accepted.
	return fetchSite === 'same-origin' && VSCODE_WEBVIEW_ORIGIN.test(exactOrigin);
}

function studioEnvRefusal(error: unknown): Response {
	const code = isStudioEnvError(error) ? error.code : 'env_unsupported';
	return new Response(
		JSON.stringify({
			error: code,
			message: error instanceof Error ? error.message : String(error)
		}),
		{ status: 500, headers: { 'content-type': 'application/json' } }
	);
}

function resolveBaseUrl(
	event: Parameters<Handle>[0]['event'],
	env: Record<string, unknown>
): string {
	const configured =
		(typeof env.VITE_BASE_URL === 'string' && env.VITE_BASE_URL.trim()) ||
		(typeof env.BASE_URL === 'string' && env.BASE_URL.trim());
	return configured || event.url.origin;
}

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.requestId = event.request.headers.get('x-request-id') ?? crypto.randomUUID();
	// In the Vite dev server the per-process env is the deployment's own env;
	// it must win so three planes can run side by side. A built Worker is
	// `dev === false` and reads only its platform bindings.
	const platformEnv = attachPlatformBindings(event, readPlatformBindings()) as Record<
		string,
		unknown
	>;
	const env = (dev ? mergeDefinedRuntimeEnv(platformEnv, privateEnv) : platformEnv) as Record<
		string,
		unknown
	>;
	// The local bypass predicate is EXACT: both flags must say local. Never
	// widen it — a cloud runtime that claims `ENVIRONMENT=local` is a
	// configuration error and refuses below.
	const local = isLocalRuntime(env);

	if (local && !validLocalRequest(event, env))
		return new Response('Local sidecar requests must stay on loopback and same-origin.', {
			status: 403
		});

	let deploymentEnv: StudioEnv;
	let studioEnv: ReturnType<typeof resolveSelectedEnv>;
	try {
		deploymentEnv = resolveDeploymentEnv(env);
		try {
			studioEnv = resolveSelectedEnv(event.cookies.get(STUDIO_ENV_COOKIE), deploymentEnv);
		} catch (error) {
			if (isStudioEnvError(error) && error.code === 'env_unknown') {
				// A client-controlled cookie can be junk. Clear it and use the
				// deployment's own plane; never fetch an unknown plane.
				event.cookies.delete(STUDIO_ENV_COOKIE, { path: '/' });
				studioEnv = resolveSelectedEnv(null, deploymentEnv);
			} else {
				throw error;
			}
		}
	} catch (error) {
		return studioEnvRefusal(error);
	}

	event.locals.deploymentEnv = deploymentEnv;
	event.locals.studioEnv = studioEnv;

	if (local) {
		event.locals.user = localOperator;
		event.locals.accessToken = null;
		// Local is the synthetic operator path — no Sentinel call, ever.
		event.locals.authSource = 'test';
		event.locals.tenantRef =
			typeof env.MEDIA_STUDIO_TENANT_REF === 'string'
				? env.MEDIA_STUDIO_TENANT_REF
				: 'local-musicvideoshow';
		const storageGateBypass =
			event.url.pathname === '/api/local/storage' ||
			event.url.pathname === '/api/local/storage/events' ||
			event.url.pathname === '/api/local/readiness' ||
			event.url.pathname === '/api/health';
		const isBroadcastStatusPoll =
			event.url.pathname === '/api/local/show-compiler/broadcast/status' &&
			(event.url.searchParams.get('poll') === '1' || event.url.searchParams.get('poll') === 'true');
		const isReadOnlyMethod =
			(event.request.method === 'GET' || event.request.method === 'HEAD') && !isBroadcastStatusPoll;
		if (
			mediaReady &&
			event.url.pathname.startsWith('/api/') &&
			!storageGateBypass &&
			!(await mediaReady({ readOnly: isReadOnlyMethod }))
		) {
			dataStoreHooks?.requestRecovery();
			const snap = dataStoreHooks?.getSnapshot();
			const retryAfterMs = snap?.retryAfterMs ?? 2_500;
			const storageState = snap?.state ?? 'offline';
			const isAutoRecovering = storageState === 'reconnecting' || storageState === 'warming_up';
			return Response.json(
				{
					ok: false,
					error: 'working_storage_offline',
					storageState,
					recoverable: snap?.recoverable ?? isAutoRecovering,
					retryAfterMs,
					storageLabel: snap?.label ?? null,
					storageId: snap?.locationId ?? null,
					message: isAutoRecovering
						? `Reconnecting to ${snap?.label ?? 'working storage'} — retrying automatically…`
						: 'Reconnect working storage in Settings. Media operations are paused.'
				},
				{
					status: 503,
					headers: {
						'cache-control': 'no-store',
						'retry-after': String(Math.max(1, Math.ceil(retryAfterMs / 1000)))
					}
				}
			);
		}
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
	let response: Response;
	if (local) {
		const request = mediaReady ? desktopRequestBody(event.request, event.url.pathname) : event.request;
		if (request instanceof Response) return request;
		response = await resolve(request === event.request ? event : { ...event, request });
	} else {
		let plane: RemotePlane;
		try {
			plane = resolveRemotePlane(studioEnv, deploymentEnv, env);
		} catch (error) {
			return studioEnvRefusal(error);
		}
		// Construct the auth handle PER REQUEST with the selected plane's explicit
		// hosts. No module singleton, and platform.env is never mutated.
		const authHandle = createAuthHandle({
			apiUrl: plane.sentinelApiUrl,
			jwksUrl: plane.sentinelJwksUrl,
			baseUrl: resolveBaseUrl(event, env)
		});
		response = await authHandle({ event, resolve });
	}
	const csp = response.headers.get('content-security-policy');
	if (csp && deploymentEnv === 'prod') {
		response.headers.set('content-security-policy', deploymentCsp(csp, deploymentEnv));
	}
	response.headers.set('x-request-id', event.locals.requestId);
	logger.info('request.complete', {
		requestId: event.locals.requestId,
		method: event.request.method,
		path: event.url.pathname,
		status: response.status,
		durationMs: Date.now() - start
	});
	return securityHeaders(response, local, event.url.pathname);
};
