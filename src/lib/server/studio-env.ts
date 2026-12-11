// SPDX-License-Identifier: MIT
/**
 * The ONE deployment / remote-plane resolver for the Studio.
 *
 * Every surface that talks to a remote plane (Sentinel auth, the RIC gateway,
 * the live Showrunner) resolves its hosts here. There is no second mapping and
 * no client-supplied URL: a value can only come from trusted deployment
 * configuration (`wrangler*.jsonc`, `.env`), and only when its origin is in the
 * fixed allowlist for the deployment's own plane. Cross-plane selection (the
 * operator switching the plane) uses that plane's fixed registry, never the
 * other plane's overrides.
 *
 * Deployment (`ENVIRONMENT`) and selected plane (`studio_env_v1` cookie) are
 * different axes:
 *
 *  - `local`   — the sidecar. Never calls a remote auth plane.
 *  - `feature` — a preview deployment. Reports itself as `feature`, but ALWAYS
 *                uses the dev remote plane. It can never select prod.
 *  - `dev`     — the dev worker.
 *  - `prod`    — the production worker.
 *
 * A missing or unknown `ENVIRONMENT` on a cloud runtime is a loud classified
 * refusal (`env_unsupported`). We never silently default a cloud deployment to
 * prod.
 */

export const STUDIO_ENV_COOKIE = 'studio_env_v1';

export type StudioEnv = 'local' | 'feature' | 'dev' | 'prod';
/** The values the `studio_env_v1` cookie is allowed to select. */
export type SelectableEnv = 'dev' | 'prod';
/** The resolved plane, including the local deployment (which has no remote). */
export type SelectedEnv = 'local' | SelectableEnv;

export type StudioEnvErrorCode = 'env_unsupported' | 'env_unknown' | 'remote_origin_not_allowed';

/** A classified refusal. Never a silent fallback. */
export class StudioEnvError extends Error {
	readonly code: StudioEnvErrorCode;

	constructor(code: StudioEnvErrorCode, message: string) {
		super(message);
		this.name = 'StudioEnvError';
		this.code = code;
	}
}

export function isStudioEnvError(value: unknown): value is StudioEnvError {
	return value instanceof StudioEnvError;
}

export type RuntimeEnv = Record<string, unknown>;

export const PLANE_HOSTS = {
	dev: {
		sentinel: 'https://dev-sentinel.ocmeregistry.com',
		gateway: 'https://gateway-dev.theric.link',
		showrunner: 'https://dev.musicvideoshow.ai',
		ocmeco: 'https://dev.ocmeco.org'
	},
	prod: {
		sentinel: 'https://sentinel.ocmeregistry.com',
		gateway: 'https://gateway.theric.link',
		showrunner: 'https://musicvideoshow.ai',
		ocmeco: 'https://ocmeco.org'
	}
} as const;

/**
 * Fixed allowlists, keyed by the plane being selected. A deployment override
 * must resolve to exactly one of these origins. This is the whole SSRF
 * boundary: an attacker who controls a config value still cannot point the
 * Studio at an arbitrary host.
 */
export const PLANE_ORIGINS: Record<SelectableEnv, ReadonlySet<string>> = {
	dev: new Set([
		'https://dev-sentinel.ocmeregistry.com',
		'https://gateway-dev.theric.link',
		'https://dev.musicvideoshow.ai'
	]),
	prod: new Set([
		'https://sentinel.ocmeregistry.com',
		'https://gateway.theric.link',
		'https://musicvideoshow.ai',
		// Channel 2 Action Sports Network showrunners
		'https://surfingvideos.link',
		'https://redrocksrule.link',
		'https://popfilms.link',
		'https://mythosengine.link',
		// Channel 3 Solunaria 24/7 showrunner
		'https://spacetimeengine.link',
		// Channel 6 Desert Shack 24/7 showrunner
		'https://captainbrak.link'
	])
};

const SENTINEL_API_SUFFIX = '/api';
const JWKS_PATH = '/.well-known/jwks.json';

export interface RemotePlane {
	/** The remote plane actually used. `local` selections map to `dev`. */
	target: SelectableEnv;
	/** Sentinel API base, always normalised to `<origin>/api`. */
	sentinelApiUrl: string;
	/** JWKS document for signature verification. */
	sentinelJwksUrl: string;
	/** RIC gateway base. */
	ricGatewayUrl: string;
	/** Live Showrunner base. */
	showrunnerBaseUrl: string;
}

export interface StudioContext {
	deploymentEnv: StudioEnv;
	studioEnv: SelectedEnv;
	/** Null only for a local deployment — local never calls a remote plane. */
	plane: RemotePlane | null;
	remotePlaneLabel: string;
}

function envString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isCloudRuntime(runtimeEnv: RuntimeEnv): boolean {
	return envString(runtimeEnv.MEDIA_STUDIO_RUNTIME) === 'cloudflare';
}

function trimTrailingSlashes(value: string): string {
	let result = value;
	while (result.endsWith('/')) result = result.slice(0, -1);
	return result;
}

function parseHttpsUrl(raw: string, variable: string, allowed: ReadonlySet<string>): URL {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new StudioEnvError(
			'remote_origin_not_allowed',
			`${variable} is not a valid absolute URL: ${JSON.stringify(raw)}`
		);
	}
	// The Vite dev server runs three planes side by side against a loopback
	// stub; a built Worker is always `DEV === false` and can never take this
	// path. This is a development-only transport allowance, not a runtime flag.
	const devLoopback =
		import.meta.env.DEV &&
		url.protocol === 'http:' &&
		(url.hostname === '127.0.0.1' || url.hostname === 'localhost');
	if (url.protocol !== 'https:' && !devLoopback) {
		throw new StudioEnvError(
			'remote_origin_not_allowed',
			`${variable} must use https; got ${JSON.stringify(url.protocol)}`
		);
	}
	if (url.username || url.password) {
		throw new StudioEnvError(
			'remote_origin_not_allowed',
			`${variable} must not carry userinfo`
		);
	}
	if (!allowed.has(url.origin) && !devLoopback) {
		throw new StudioEnvError(
			'remote_origin_not_allowed',
			`${variable} origin ${url.origin} is not allowlisted for this plane`
		);
	}
	return url;
}

/**
 * An override is deployment configuration for the DEPLOYMENT's own plane. It
 * is always validated against that plane's allowlist (so a foreign or
 * wrong-plane value refuses), and it is applied only when the request selects
 * that same plane. Selecting the other plane uses its fixed registry — a dev
 * deployment's overrides must never become a prod host.
 */
function resolveOrigin(
	rawValue: unknown,
	fallback: string,
	variable: string,
	allowed: ReadonlySet<string>,
	applyOverrides: boolean
): string {
	const raw = envString(rawValue);
	if (!raw) return fallback;
	const url = parseHttpsUrl(raw, variable, allowed);
	if (!applyOverrides) return fallback;
	// Preserve a deployment's path prefix (a plane root may be `/dev`), while
	// normalising trailing slashes so `https://host/` and `https://host` cannot
	// produce two different authorities.
	return trimTrailingSlashes(`${url.origin}${url.pathname}`);
}

function normaliseSentinelApiUrl(origin: string): string {
	const trimmed = trimTrailingSlashes(origin);
	return trimmed.endsWith(SENTINEL_API_SUFFIX) ? trimmed : `${trimmed}${SENTINEL_API_SUFFIX}`;
}

function deriveJwksUrl(sentinelApiUrl: string): string {
	const withoutApi = sentinelApiUrl.endsWith(SENTINEL_API_SUFFIX)
		? sentinelApiUrl.slice(0, -SENTINEL_API_SUFFIX.length)
		: sentinelApiUrl;
	return `${trimTrailingSlashes(withoutApi)}${JWKS_PATH}`;
}

/**
 * Resolve the deployment environment from `ENVIRONMENT`.
 *
 * `feature` is preserved as a deployment label (the operator must be able to
 * see it) but it is not a remote plane of its own: `resolveRemotePlane` maps it
 * to dev. A cloud runtime with a missing or unknown value refuses loudly.
 */
export function resolveDeploymentEnv(runtimeEnv: RuntimeEnv): StudioEnv {
	const raw = envString(runtimeEnv.ENVIRONMENT)?.toLowerCase();
	const cloud = isCloudRuntime(runtimeEnv);

	if (!raw) {
		if (cloud) {
			throw new StudioEnvError(
				'env_unsupported',
				'ENVIRONMENT is required on a cloud runtime; refusing to infer a plane'
			);
		}
		return 'local';
	}

	if (raw === 'local') {
		if (cloud) {
			throw new StudioEnvError(
				'env_unsupported',
				'ENVIRONMENT=local is invalid on a cloud runtime (MEDIA_STUDIO_RUNTIME=cloudflare)'
			);
		}
		return 'local';
	}

	if (raw === 'feature' || raw === 'dev' || raw === 'prod') {
		return raw;
	}

	throw new StudioEnvError(
		'env_unsupported',
		`Unsupported ENVIRONMENT ${JSON.stringify(raw)}; expected local|feature|dev|prod`
	);
}

/**
 * Resolve the operator-selected plane from the `studio_env_v1` cookie.
 *
 * A local deployment is always `local` (the cookie can never turn it into a
 * remote caller). Missing/blank values default to the deployment's own plane
 * (`feature` and `dev` → `dev`, `prod` → `prod`). A present but unknown value
 * refuses `env_unknown` before any fetch happens.
 */
export function resolveSelectedEnv(
	cookieValue: string | null | undefined,
	deploymentEnv: StudioEnv
): SelectedEnv {
	// Local is deployment-bound; a cookie never turns it into a remote caller.
	if (deploymentEnv === 'local') return 'local';

	const raw = typeof cookieValue === 'string' ? cookieValue.trim().toLowerCase() : '';

	// A feature (preview) deployment is pinned to the dev plane. It can never be
	// turned into a prod caller, whatever a valid cookie says — but an unknown
	// value is still a loud refusal, never silently ignored.
	if (deploymentEnv === 'feature') {
		if (raw && raw !== 'dev' && raw !== 'prod') {
			throw new StudioEnvError(
				'env_unknown',
				`Unknown ${STUDIO_ENV_COOKIE} value ${JSON.stringify(cookieValue)}; expected dev|prod`
			);
		}
		return 'dev';
	}

	if (!raw) return deploymentEnv === 'prod' ? 'prod' : 'dev';
	if (raw === 'dev' || raw === 'prod') return raw;

	throw new StudioEnvError(
		'env_unknown',
		`Unknown ${STUDIO_ENV_COOKIE} value ${JSON.stringify(cookieValue)}; expected dev|prod`
	);
}

/**
 * Resolve every remote host for the selected plane.
 *
 * Config overrides are accepted ONLY for the four documented variables and
 * ONLY when their origin is allowlisted for the DEPLOYMENT's own plane. They
 * are applied when the request selects that plane; a cross-plane selection
 * uses the selected plane's fixed registry instead, so a dev override can
 * never become a prod host. There is no client-supplied input on this path.
 */
export function resolveRemotePlane(
	selectedEnv: SelectedEnv,
	deploymentEnv: StudioEnv,
	runtimeEnv: RuntimeEnv
): RemotePlane {
	// A feature deployment must use the dev plane; local selections also use the
	// dev plane. Only an explicit `prod` selection on a dev/prod deployment
	// reaches the prod hosts. This is defence in depth beside
	// resolveSelectedEnv()'s feature pin.
	const target: SelectableEnv =
		deploymentEnv === 'feature' ? 'dev' : selectedEnv === 'prod' ? 'prod' : 'dev';
	// The deployment owns one plane's overrides (feature and local → dev).
	const ownPlane: SelectableEnv = deploymentEnv === 'prod' ? 'prod' : 'dev';
	const applyOverrides = target === ownPlane;

	const hosts = PLANE_HOSTS[target];
	const allowed = PLANE_ORIGINS[ownPlane];

	const sentinelOrigin = resolveOrigin(
		runtimeEnv.SENTINEL_API_URL,
		hosts.sentinel,
		'SENTINEL_API_URL',
		allowed,
		applyOverrides
	);
	const sentinelApiUrl = normaliseSentinelApiUrl(sentinelOrigin);

	const defaultJwksUrl = deriveJwksUrl(sentinelApiUrl);
	const jwksOverride = envString(runtimeEnv.SENTINEL_JWKS_URL);
	let sentinelJwksUrl = defaultJwksUrl;
	if (jwksOverride) {
		const jwksUrl = parseHttpsUrl(jwksOverride, 'SENTINEL_JWKS_URL', allowed);
		if (applyOverrides) sentinelJwksUrl = jwksUrl.toString();
	}

	const ricGatewayUrl = resolveOrigin(
		runtimeEnv.RIC_GATEWAY_URL,
		hosts.gateway,
		'RIC_GATEWAY_URL',
		allowed,
		applyOverrides
	);

	// Allow custom Showrunner Cubi v2 domains configured via SHOWRUNNER_ALLOWED_ORIGINS
	// (HTTPS public FQDNs, or loopback in dev) without weakening Sentinel or RIC pinning.
	const showrunnerAllowed = new Set(allowed);
	for (const extraOrigin of parseExtraShowrunnerOrigins(runtimeEnv.SHOWRUNNER_ALLOWED_ORIGINS)) {
		showrunnerAllowed.add(extraOrigin);
	}
	const showrunnerBaseUrl = resolveOrigin(
		runtimeEnv.SHOWRUNNER_BASE_URL,
		hosts.showrunner,
		'SHOWRUNNER_BASE_URL',
		showrunnerAllowed,
		applyOverrides
	);

	return { target, sentinelApiUrl, sentinelJwksUrl, ricGatewayUrl, showrunnerBaseUrl };
}

export function parseExtraShowrunnerOrigins(raw: unknown): string[] {
	const value = envString(raw);
	if (!value) return [];
	const out: string[] = [];
	for (const part of value.split(/[\s,]+/u)) {
		const trimmed = part.trim();
		if (!trimmed) continue;
		try {
			const parsed = new URL(trimmed);
			const devLoopback =
				import.meta.env.DEV &&
				parsed.protocol === 'http:' &&
				(parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
			if (parsed.protocol !== 'https:' && !devLoopback) continue;
			if (parsed.username || parsed.password || parsed.search || parsed.hash) continue;
			out.push(parsed.origin);
		} catch {
			// ignore invalid origin entries
		}
	}
	return out;
}

export function remotePlaneLabel(studioEnv: SelectedEnv, deploymentEnv: StudioEnv): string {
	if (studioEnv === 'local') return 'Local';
	if (studioEnv === 'prod') return 'Prod';
	return deploymentEnv === 'feature' ? 'Feature · dev plane' : 'Dev';
}

/**
 * One-call context for hooks, route handlers, and loaders.
 *
 * A local deployment returns `plane: null` by design: local must never call
 * Sentinel, and resolving a remote plane there would risk an unrelated config
 * override turning the sidecar into a remote caller.
 */
export function resolveStudioContext(
	runtimeEnv: RuntimeEnv,
	cookieValue: string | null | undefined
): StudioContext {
	const deploymentEnv = resolveDeploymentEnv(runtimeEnv);
	const studioEnv = resolveSelectedEnv(cookieValue, deploymentEnv);
	const plane =
		deploymentEnv === 'local' ? null : resolveRemotePlane(studioEnv, deploymentEnv, runtimeEnv);
	return {
		deploymentEnv,
		studioEnv,
		plane,
		remotePlaneLabel: remotePlaneLabel(studioEnv, deploymentEnv)
	};
}
