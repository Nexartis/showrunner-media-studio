#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Three-plane remote stub for the auth/env Playwright harness.
 *
 * ONE Node http server on 127.0.0.1:5190 serving two plane roots (`/dev/*`,
 * `/prod/*`) that deliberately differ in key material and catalog rows while
 * sharing one `kid`. No credentials, no live issuer, no TLS, no email: every
 * response is a deterministic fixture minted by `./ed25519.mjs`.
 *
 * Routes (per plane):
 *   GET  /:plane/.well-known/jwks.json
 *   GET  /:plane/gateway/api/showrunners
 *   GET  /:plane/showrunner/api/session-binding
 *   POST /:plane/api/auth/{validate,poll,claim,start-login,login-passwordless,refresh}
 *   POST /:plane/sentinel/auth/{validate,poll,claim,start-login}   (spec alias)
 *
 * Control plane (no plane prefix):
 *   POST /__control/reset
 *   POST /__control/scenario  { plane, path, status, body, delayMs }
 *   GET  /__control/requests  (method/path/status + hadAuthorization BOOLEAN —
 *                              the Authorization VALUE is never recorded)
 *
 * The server is started by Playwright's `webServer` array (see
 * `playwright.auth.config.ts`), not by a globalSetup: Playwright starts
 * webServers BEFORE globalSetup, so a setup-phase port probe would see this
 * server already bound.
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
	MEMBERSHIP_FIXTURES,
	MEMBER_EMAIL,
	PLANES,
	PLANE_KID,
	fixtureForEmail,
	identityFor,
	jwksFor,
	signJwt,
	verifyJwt
} from './ed25519.mjs';

/** @typedef {'dev' | 'prod'} Plane */
/**
 * @typedef {object} Scenario
 * @property {number} status
 * @property {unknown} body
 * @property {number} delayMs
 * @property {string | undefined} contentType
 */
/**
 * @typedef {object} RequestRecord
 * @property {number} seq
 * @property {Plane | null} plane
 * @property {string} method
 * @property {string} path
 * @property {number} status
 * @property {boolean} hadAuthorization
 * @property {string} at
 */
/**
 * @typedef {object} RequestContext
 * @property {Plane | null} plane
 * @property {string} method
 * @property {string} pathname
 * @property {boolean} hadAuthorization
 * @property {number} seq
 */

export const STUB_HOST = '127.0.0.1';
export const STUB_PORT = Number(process.env.AUTH_HARNESS_PORT ?? '5190');
export const STUB_ORIGIN = `http://${STUB_HOST}:${STUB_PORT}`;

const MAX_BODY_BYTES = 64 * 1024;
const SITE_DID = Object.freeze({
	dev: 'did:showrunner:aimvs-dev',
	prod: 'did:showrunner:aimvs'
});
/** @type {Record<Plane, Array<{ id: string, name: string, tenantRef: string, did: string }>>} */
const CATALOG = Object.freeze({
	dev: [
		{
			did: 'did:showrunner:aimvs:dev-01',
			slug: 'aimvs-dev-01',
			name: 'AIMVS Dev Showrunner',
			description: 'Development showrunner',
			logoUrl: null
		},
		{
			did: 'did:showrunner:aimvs:dev-02',
			slug: 'aimvs-dev-02',
			name: 'AIMVS Dev Rehearsal',
			description: 'Development rehearsal showrunner',
			logoUrl: null
		}
	],
	prod: [
		{
			did: 'did:showrunner:aimvs:prod-01',
			slug: 'aimvs-prod-01',
			name: 'AIMVS Showrunner',
			description: 'Production showrunner',
			logoUrl: null
		}
	]
});

/** @type {{ requests: RequestRecord[], scenarios: Map<string, Scenario>, seq: number }} */
const state = { requests: [], scenarios: new Map(), seq: 0 };

/** Drop every scenario override and every recorded request. */
export function resetState() {
	const cleared = { scenarios: state.scenarios.size, requests: state.requests.length };
	state.scenarios.clear();
	state.requests = [];
	state.seq = 0;
	return cleared;
}

/**
 * @param {string} plane
 * @param {string} path
 * @returns {string}
 */
function scenarioKey(plane, path) {
	return `${plane}${path}`;
}

/**
 * @param {string} rawPath
 * @param {'dev' | 'prod' | '*'} plane
 * @returns {string}
 */
function normaliseScenarioPath(rawPath, plane) {
	let path = rawPath.trim();
	if (!path.startsWith('/')) path = `/${path}`;
	for (const candidate of plane === '*' ? PLANES : [plane]) {
		const prefixed = `/${candidate}`;
		if (path === prefixed) return '/';
		if (path.startsWith(`${prefixed}/`)) return path.slice(prefixed.length);
	}
	return path;
}

/**
 * Persist an override for one plane route. `path` is the route AFTER the plane
 * prefix (`/gateway/api/showrunners`) or the full path (`/dev/gateway/...`).
 * @param {object} input
 * @param {'dev' | 'prod' | '*'} input.plane
 * @param {string} input.path
 * @param {number} input.status
 * @param {unknown} [input.body]
 * @param {number} [input.delayMs]
 * @param {string} [input.contentType]
 * @returns {{ key: string, scenario: Scenario }}
 */
export function setScenario(input) {
	if (input.plane !== 'dev' && input.plane !== 'prod' && input.plane !== '*') {
		throw new TypeError(
			`scenario plane must be "dev", "prod" or "*"; got ${JSON.stringify(input.plane)}`
		);
	}
	if (typeof input.path !== 'string' || !input.path.trim()) {
		throw new TypeError('scenario path must be a non-empty string');
	}
	if (!Number.isInteger(input.status) || input.status < 100 || input.status > 599) {
		throw new TypeError(
			`scenario status must be an HTTP status integer; got ${JSON.stringify(input.status)}`
		);
	}
	const delayMs = input.delayMs ?? 0;
	if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 30_000) {
		throw new TypeError(`scenario delayMs must be 0..30000; got ${JSON.stringify(input.delayMs)}`);
	}
	const plane = input.plane;
	const key = scenarioKey(plane, normaliseScenarioPath(input.path, plane));
	const scenario = {
		status: input.status,
		body: input.body ?? null,
		delayMs,
		contentType: input.contentType
	};
	state.scenarios.set(key, scenario);
	return { key, scenario };
}

/** @returns {RequestRecord[]} */
export function getRequestLog() {
	return state.requests.map((row) => ({ ...row }));
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {string | null}
 */
function bearer(req) {
	const header = req.headers.authorization;
	if (typeof header !== 'string') return null;
	const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
	return match ? match[1].trim() : null;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Record<string, unknown> | null>}
 */
async function readJsonBody(req) {
	/** @type {Buffer[]} */
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buffer.length;
		if (size > MAX_BODY_BYTES) {
			throw new Error('payload_too_large');
		}
		chunks.push(buffer);
	}
	if (size === 0) return null;
	try {
		const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
			? /** @type {Record<string, unknown>} */ (parsed)
			: null;
	} catch {
		return null;
	}
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {RequestContext} ctx
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
function send(res, ctx, status, body, headers = {}) {
	const isJson = typeof body !== 'string';
	const payload = isJson ? JSON.stringify(body ?? null) : body;
	res.writeHead(status, {
		'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
		'cache-control': 'no-store',
		...headers
	});
	res.end(payload);
	state.requests.push({
		seq: ctx.seq,
		plane: ctx.plane,
		method: ctx.method,
		path: ctx.pathname,
		status,
		hadAuthorization: ctx.hadAuthorization,
		at: new Date().toISOString()
	});
}

/**
 * @param {string} pathname
 * @returns {{ plane: Plane, rest: string } | null}
 */
function planeRoute(pathname) {
	const match = /^\/(dev|prod)(\/.*)?$/u.exec(pathname);
	if (!match) return null;
	const plane = /** @type {Plane} */ (match[1]);
	return { plane, rest: match[2] ?? '/' };
}

/**
 * @param {string} email
 * @returns {string}
 */
function hashEmail(email) {
	return Buffer.from(email.toLowerCase(), 'utf8').toString('base64url').slice(0, 16);
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {RequestContext} ctx
 * @param {Plane} plane
 * @param {string} rest
 * @param {string} pathname
 */
async function handlePlane(req, res, ctx, plane, rest, pathname) {
	const scenario =
		state.scenarios.get(scenarioKey(plane, rest)) ?? state.scenarios.get(scenarioKey('*', rest));
	if (scenario) {
		if (scenario.delayMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, scenario.delayMs));
		}
		send(res, ctx, scenario.status, scenario.body, {
			...(scenario.contentType ? { 'content-type': scenario.contentType } : {})
		});
		return;
	}

	if (req.method === 'GET' && rest === '/.well-known/jwks.json') {
		send(res, ctx, 200, jwksFor(plane));
		return;
	}

	if (req.method === 'GET' && rest === '/gateway/api/showrunners') {
		send(res, ctx, 200, {
			success: true,
			data: { showrunners: CATALOG[plane], total: CATALOG[plane].length }
		});
		return;
	}

	if (req.method === 'GET' && rest === '/gateway/api/sites') {
		// Publish-safe site directory: one addressed site per catalog row. The
		// studio's picker UI intercepts its own /api/showrunners call in the
		// state specs; this route exists so the server path and the harness
		// probe agree on a contract shape.
		const sites = CATALOG[plane].map((row, index) => ({
			site_did: `${row.did}:site:${index === 0 ? 'main' : `s${index + 1}`}`,
			showrunner_did: row.did,
			showrunner_slug: row.slug,
			site_slug: index === 0 ? 'main' : `s${index + 1}`,
			name: index === 0 ? `${row.name} Main` : `${row.name} Site ${index + 1}`,
			character_badge_name: null,
			character_badge_label: null,
			domain: index === 0 ? (plane === 'dev' ? 'dev.showrunner.link' : 'musicvideoshow.ai') : null,
			status: 'active'
		}));
		send(res, ctx, 200, { success: true, data: { sites, total: sites.length } });
		return;
	}

	if (req.method === 'GET' && rest === '/showrunner/api/session-binding') {
		const token = bearer(req);
		if (!token) {
			send(
				res,
				ctx,
				401,
				{ error: 'unauthorized', reason: 'missing_bearer' },
				{
					'www-authenticate': 'Bearer'
				}
			);
			return;
		}
		const outcome = verifyJwt(plane, token);
		if (!outcome.valid || !outcome.payload) {
			send(
				res,
				ctx,
				401,
				{ error: 'unauthorized', reason: outcome.reason ?? 'invalid_token' },
				{ 'www-authenticate': 'Bearer' }
			);
			return;
		}
		const identity = identityFor(outcome.payload.email);
		const fixture = fixtureForEmail(outcome.payload.email);
		send(res, ctx, 200, {
			ok: true,
			schemaVersion: 'showrunner-session-binding/1',
			authenticated: true,
			actorId: identity.sub,
			sub: outcome.payload.sub,
			email: outcome.payload.email,
			did: CATALOG[plane][0].did,
			siteDid: SITE_DID[plane],
			role: fixture.role,
			membershipStatus: fixture.membershipStatus,
			ownerFallback: fixture.ownerFallback,
			resolvedAt: new Date().toISOString(),
			source: 'sentinel-validate'
		});
		return;
	}

	if (
		req.method === 'POST' &&
		(rest.startsWith('/api/auth/') || rest.startsWith('/sentinel/auth/'))
	) {
		const action = rest.slice(rest.lastIndexOf('/') + 1);
		await handleSentinelAuth(req, res, ctx, plane, action);
		return;
	}

	send(res, ctx, 404, { error: 'not_found', plane, path: pathname });
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {RequestContext} ctx
 * @param {Plane} plane
 * @param {string} action
 */
async function handleSentinelAuth(req, res, ctx, plane, action) {
	const body = await readJsonBody(req);
	const email = typeof body?.email === 'string' ? body.email : MEMBER_EMAIL;

	if (action === 'start-login' || action === 'login-passwordless') {
		send(res, ctx, 200, {
			code: 0,
			success: true,
			status: 'pending',
			transactionId: `txn-${hashEmail(email)}`,
			clientToken: `client-${hashEmail(email)}`,
			message: 'If this email is registered, you will receive a magic link shortly.'
		});
		return;
	}

	if (action === 'poll') {
		// The harness completes the passwordless transaction immediately; the
		// claim route then mints the plane's token. No email is involved.
		send(res, ctx, 200, {
			code: 0,
			success: true,
			status: 'completed',
			plane,
			redirect_context: '/'
		});
		return;
	}

	if (action === 'claim') {
		const minted = signJwt(plane, { email });
		send(res, ctx, 200, {
			code: 0,
			success: true,
			token_type: 'Bearer',
			expires_in: 900,
			access_token: minted.token,
			refresh_token: `rt-${hashEmail(email)}`
		});
		return;
	}

	if (action === 'refresh') {
		const minted = signJwt(plane, { email });
		send(res, ctx, 200, {
			code: 0,
			success: true,
			token_type: 'Bearer',
			expires_in: 900,
			access_token: minted.token
		});
		return;
	}

	if (action === 'validate') {
		const token = (typeof body?.token === 'string' ? body.token : null) ?? bearer(req);
		const outcome = token ? verifyJwt(plane, token) : { valid: false, reason: 'missing_token' };
		if (!outcome.valid || !outcome.payload) {
			send(res, ctx, 401, {
				valid: false,
				code: 401,
				error: 'invalid_token',
				reason: outcome.reason ?? 'invalid_token',
				plane
			});
			return;
		}
		send(res, ctx, 200, { valid: true, code: 0, plane, claims: outcome.payload });
		return;
	}

	send(res, ctx, 404, { error: 'not_found', plane, action });
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {RequestContext} ctx
 * @returns {Promise<boolean>} true when the request was a control call
 */
async function handleControl(req, res, ctx) {
	const { pathname } = ctx;

	if (req.method === 'POST' && pathname === '/__control/reset') {
		const cleared = resetState();
		send(res, ctx, 200, { ok: true, cleared });
		return true;
	}

	if (req.method === 'POST' && pathname === '/__control/scenario') {
		const body = (await readJsonBody(req)) ?? {};
		try {
			const applied = setScenario({
				plane: /** @type {'dev' | 'prod' | '*'} */ (body.plane),
				path: /** @type {string} */ (body.path),
				status: /** @type {number} */ (body.status),
				body: body.body,
				delayMs: typeof body.delayMs === 'number' ? body.delayMs : 0,
				contentType: typeof body.contentType === 'string' ? body.contentType : undefined
			});
			send(res, ctx, 200, { ok: true, key: applied.key, scenario: applied.scenario });
		} catch (error) {
			send(res, ctx, 400, {
				error: 'invalid_scenario',
				message: error instanceof Error ? error.message : String(error)
			});
		}
		return true;
	}

	if (req.method === 'GET' && pathname === '/__control/requests') {
		send(res, ctx, 200, { requests: getRequestLog() });
		return true;
	}

	if (pathname.startsWith('/__control/')) {
		send(res, ctx, 404, { error: 'not_found', path: pathname });
		return true;
	}

	return false;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
async function handle(req, res) {
	const url = new URL(req.url ?? '/', STUB_ORIGIN);
	const route = planeRoute(url.pathname);
	/** @type {RequestContext} */
	const ctx = {
		plane: route?.plane ?? null,
		method: req.method ?? 'GET',
		pathname: url.pathname,
		hadAuthorization: bearer(req) !== null,
		seq: (state.seq += 1)
	};

	try {
		if (route) {
			await handlePlane(req, res, ctx, route.plane, route.rest, url.pathname);
			return;
		}
		const handled = await handleControl(req, res, ctx);
		if (!handled) {
			send(res, ctx, 404, {
				error: 'not_found',
				planes: PLANES,
				hint: 'use /dev/* or /prod/*; control lives under /__control/*'
			});
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message === 'payload_too_large') {
			send(res, ctx, 413, { error: 'payload_too_large' });
			return;
		}
		send(res, ctx, 500, { error: 'harness_error', message });
	}
}

export const server = createServer(handle);

/**
 * Start the stub explicitly (tests/tools); the CLI path starts it on import.
 * @returns {Promise<import('node:http').Server>}
 */
export function startStub() {
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(STUB_PORT, STUB_HOST, () => {
			server.off('error', reject);
			resolve(server);
		});
	});
}

/**
 * The Playwright webServer command runs this file directly. A bound port is a
 * classified refusal, never a silent bind to another port.
 */
async function main() {
	server.on('error', (error) => {
		if (/** @type {NodeJS.ErrnoException} */ (error).code === 'EADDRINUSE') {
			console.error(
				`[auth-harness] port_in_use ${STUB_ORIGIN} is already bound; free it or set AUTH_HARNESS_PORT`
			);
			process.exit(1);
		}
		console.error(
			`[auth-harness] server_error ${error instanceof Error ? error.message : String(error)}`
		);
		process.exit(1);
	});
	await startStub();
	console.log(`[auth-harness] ready ${STUB_ORIGIN} kid=${PLANE_KID} planes=${PLANES.join(',')}`);
	console.log(
		`[auth-harness] fixtures ${Object.keys(MEMBERSHIP_FIXTURES).join(', ')} (member/non-member/owner-fallback)`
	);
}

const invokedDirectly =
	typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
	const shutdown = () => {
		server.close(() => process.exit(0));
		setTimeout(() => process.exit(0), 2_000).unref();
	};
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
	await main();
}
