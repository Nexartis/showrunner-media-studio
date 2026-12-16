// SPDX-License-Identifier: MIT
import { mergeDefinedRuntimeEnv } from '../config/runtime';
/**
 * The one client for the Showrunner remote plane.
 *
 * It owns two bearer-only reads:
 *
 *  - `GET {SHOWRUNNER_BASE_URL}/api/session-binding` — the tenant
 *    `showrunner-session-binding/1` contract (membership proof for the bound
 *    Showrunner), and
 *  - `GET {RIC_GATEWAY_URL}/api/showrunners` — the global catalog that feeds the
 *    picker.
 *
 * Both validate their base URL before the first byte leaves the process: https,
 * no userinfo, no query/fragment, optionally pinned to the resolved plane's
 * origin allowlist, a hard timeout, and `redirect: 'error'` so a 30x can never
 * turn an allowlisted host into a fetch to somewhere else. Responses are never
 * cached; the proxy route sets `Cache-Control: no-store`, and a `present`
 * binding is re-probed on every selection read.
 */
import * as privateEnv from '$app/env/private';
import { areWebvhDidsEquivalent } from '../did/ocme-did';
import {
	PLANE_ORIGINS,
	parseExtraShowrunnerOrigins,
	resolveRemotePlane,
	type RemotePlane,
	type SelectableEnv,
	type SelectedEnv,
	type StudioEnv
} from './studio-env';
import type { ShowrunnerSelection } from './showrunner-selection';

export const SHOWRUNNER_BINDING_SCHEMA = 'showrunner-session-binding/1' as const;

export interface ShowrunnerSessionBinding {
	ok: true;
	schemaVersion: typeof SHOWRUNNER_BINDING_SCHEMA;
	authenticated: true;
	actorId: string;
	sub: string;
	email: string;
	did: string;
	siteDid: string;
	/** `null` when `membershipStatus` is `none` (wire-contract invariant). */
	role: string | null;
	membershipStatus: 'active' | 'none';
	ownerFallback: boolean;
	resolvedAt: string;
	source: 'sentinel-validate';
}

export const SHOWRUNNER_BINDING_TIMEOUT_MS = 5_000;
export const SHOWRUNNER_CATALOG_TIMEOUT_MS = 8_000;

/** A remote contract body is a small JSON document; never materialize a flood. */
export const SHOWRUNNER_REMOTE_BODY_MAX_BYTES = 256 * 1024;

async function readBoundedJsonBody(response: Response, maxBytes: number): Promise<unknown> {
	const declared = response.headers.get('content-length');
	if (declared !== null && /^\d+$/u.test(declared.trim()) && Number(declared) > maxBytes) {
		throw new Error('response body too large');
	}
	const text = await response.text();
	if (new TextEncoder().encode(text).byteLength > maxBytes) {
		throw new Error('response body too large');
	}
	return JSON.parse(text) as unknown;
}

/** Wire-contract bounds. */
const ID_MAX_CHARS = 200;
const EMAIL_MAX_CHARS = 320;
const DID_MAX_CHARS = 2048;
const ROLE_MAX_CHARS = 200;

const BINDING_REQUIRED_KEYS = [
	'ok',
	'schemaVersion',
	'authenticated',
	'actorId',
	'sub',
	'email',
	'did',
	'siteDid',
	'role',
	'membershipStatus',
	'ownerFallback',
	'resolvedAt',
	'source'
] as const;
const BINDING_KEYS = new Set<string>(BINDING_REQUIRED_KEYS);

const ISO_UTC_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/u;

/**
 * A binding is re-probed on every selection read. This constant documents the
 * ceiling: if a future cache is introduced it may not outlive one minute.
 */
export const SHOWRUNNER_BINDING_MAX_CACHE_AGE_MS = 60_000;

export type ShowrunnerBindingFailureClass =
	| 'showrunner_binding_contract_mismatch'
	| 'binding_authentication_required'
	| 'probe_forbidden'
	| 'showrunner_binding_unavailable'
	| 'probe_rate_limited'
	| 'probe_error';

export interface ShowrunnerBindingSuccess {
	ok: true;
	status: 200;
	binding: ShowrunnerSessionBinding;
	checkedAt: string;
}

export interface ShowrunnerBindingFailure {
	ok: false;
	/** Machine-readable class. `code` is a compatibility alias. */
	class: ShowrunnerBindingFailureClass;
	code: ShowrunnerBindingFailureClass;
	status: number;
	message: string;
	subReason?: 'receiver_absent';
	upstreamStatus?: number;
	checkedAt: string;
}

export type ShowrunnerBindingResult = ShowrunnerBindingSuccess | ShowrunnerBindingFailure;

export interface FetchShowrunnerBindingInput {
	baseUrl: string;
	accessToken: string;
	fetchFn: typeof fetch;
	/** The resolved plane's origin allowlist. */
	allowedOrigins?: readonly string[];
	timeoutMs?: number;
}

interface ValidatedBase {
	ok: true;
	baseUrl: string;
}

interface InvalidBase {
	ok: false;
	message: string;
}

function validateBaseUrl(
	raw: string,
	allowedOrigins?: readonly string[]
): ValidatedBase | InvalidBase {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, message: 'A Showrunner base URL is required.' };
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return { ok: false, message: 'The Showrunner base URL is not an absolute URL.' };
	}
	// Dev-only parity with studio-env: the Vite dev server may target a
	// loopback stub. A built Worker is always `DEV === false`.
	const devLoopback =
		import.meta.env.DEV &&
		url.protocol === 'http:' &&
		(url.hostname === '127.0.0.1' || url.hostname === 'localhost');
	if (url.protocol !== 'https:' && !devLoopback) {
		return { ok: false, message: 'The Showrunner base URL must use https.' };
	}
	if (url.username || url.password) {
		return { ok: false, message: 'The Showrunner base URL must not carry userinfo.' };
	}
	if (url.search || url.hash) {
		return { ok: false, message: 'The Showrunner base URL must not carry a query or fragment.' };
	}
	if (allowedOrigins && !allowedOrigins.includes(url.origin) && !devLoopback) {
		return {
			ok: false,
			message: 'The Showrunner base URL origin is not allowlisted for the resolved plane.'
		};
	}
	const path = url.pathname.replace(/\/+$/u, '');
	return { ok: true, baseUrl: `${url.origin}${path}` };
}

function failure(
	errorClass: ShowrunnerBindingFailureClass,
	status: number,
	message: string,
	extra: { subReason?: 'receiver_absent'; upstreamStatus?: number } = {}
): ShowrunnerBindingFailure {
	return {
		ok: false,
		class: errorClass,
		code: errorClass,
		status,
		message,
		...(extra.subReason ? { subReason: extra.subReason } : {}),
		...(extra.upstreamStatus !== undefined ? { upstreamStatus: extra.upstreamStatus } : {}),
		checkedAt: new Date().toISOString()
	};
}

function mismatch(message: string): Error {
	return new Error(`showrunner_binding_contract_mismatch: ${message}`);
}

function boundedString(value: unknown, maxChars: number): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	if (!trimmed || value.length > maxChars) return undefined;
	return trimmed;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
	const value = record[key];
	return typeof value === 'string' ? value : undefined;
}

function isStrictIsoUtc(value: string): boolean {
	const match = ISO_UTC_TIMESTAMP_RE.exec(value);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	const second = Number(match[6]);
	if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
		return false;
	}
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	date.setUTCHours(hour, minute, second, 0);
	return (
		date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
	);
}

/**
 * Parse the tenant contract EXACTLY, mirroring
 * `@nexartis/showrunner-session-binding` (wire contract v1):
 *
 *  - literal `schemaVersion` and `source`;
 *  - exact-key discipline (an extra key refuses);
 *  - `role: null` when `membershipStatus === 'none'`;
 *  - a non-empty `role` when `membershipStatus === 'active'`;
 *  - strict ISO-8601 UTC `resolvedAt` (`Z`, calendar-valid).
 */
export function parseShowrunnerBinding(payload: unknown): ShowrunnerSessionBinding {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		throw mismatch('body is not an object');
	}
	const record = payload as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!BINDING_KEYS.has(key)) throw mismatch(`unknown key ${JSON.stringify(key)}`);
	}
	for (const key of BINDING_REQUIRED_KEYS) {
		if (record[key] === undefined) throw mismatch(`missing required key ${JSON.stringify(key)}`);
	}
	if (record.schemaVersion !== SHOWRUNNER_BINDING_SCHEMA) {
		throw mismatch(`unsupported schemaVersion ${JSON.stringify(record.schemaVersion)}`);
	}
	if (record.ok !== true) throw mismatch('ok is not true');
	if (record.authenticated !== true) throw mismatch('authenticated must be true');
	if (typeof record.ownerFallback !== 'boolean') throw mismatch('ownerFallback must be a boolean');

	const actorId = boundedString(record.actorId, ID_MAX_CHARS);
	const sub = boundedString(record.sub, ID_MAX_CHARS);
	const email = boundedString(record.email, EMAIL_MAX_CHARS);
	const did = boundedString(record.did, DID_MAX_CHARS);
	const siteDid = boundedString(record.siteDid, DID_MAX_CHARS);
	if (!actorId) throw mismatch('actorId must be a non-blank bounded string');
	if (!sub) throw mismatch('sub must be a non-blank bounded string');
	if (!email) throw mismatch('email must be a non-blank bounded string');
	if (!did) throw mismatch('did must be a non-blank bounded string');
	if (!siteDid) throw mismatch('siteDid must be a non-blank bounded string');

	const membershipStatus = record.membershipStatus;
	if (membershipStatus !== 'active' && membershipStatus !== 'none') {
		throw mismatch('membershipStatus must be active or none');
	}
	let role: string | null;
	if (membershipStatus === 'none') {
		if (record.role !== null) throw mismatch('role must be null when membershipStatus is none');
		if (record.ownerFallback !== false) {
			throw mismatch('ownerFallback must be false when membershipStatus is none');
		}
		role = null;
	} else {
		const boundedRole = boundedString(record.role, ROLE_MAX_CHARS);
		if (!boundedRole) {
			throw mismatch('role must be a non-empty bounded string when membershipStatus is active');
		}
		role = boundedRole;
	}

	const resolvedAt = typeof record.resolvedAt === 'string' ? record.resolvedAt : '';
	if (!isStrictIsoUtc(resolvedAt)) {
		throw mismatch('resolvedAt must be a strict ISO-8601 UTC timestamp ending in Z');
	}
	if (record.source !== 'sentinel-validate') {
		throw mismatch(`unsupported source ${JSON.stringify(record.source)}`);
	}

	return {
		ok: true,
		schemaVersion: SHOWRUNNER_BINDING_SCHEMA,
		authenticated: true,
		actorId,
		sub,
		email,
		did,
		siteDid,
		role,
		membershipStatus,
		ownerFallback: record.ownerFallback,
		resolvedAt,
		source: 'sentinel-validate'
	};
}

/**
 * The binding probe for ONE base URL. Never follows a redirect, never caches,
 * never logs the token or the email.
 */
export async function fetchShowrunnerBinding(
	input: FetchShowrunnerBindingInput
): Promise<ShowrunnerBindingResult> {
	const token = input.accessToken.trim();
	if (!token) {
		return failure(
			'binding_authentication_required',
			401,
			'A bearer token is required to probe the Showrunner binding.'
		);
	}
	const validated = validateBaseUrl(input.baseUrl, input.allowedOrigins);
	if (!validated.ok) {
		return failure('probe_error', 502, validated.message);
	}

	let response: Response;
	try {
		response = await input.fetchFn(`${validated.baseUrl}/api/session-binding`, {
			method: 'GET',
			headers: { accept: 'application/json', authorization: `Bearer ${token}` },
			redirect: 'error',
			cache: 'no-store',
			signal: AbortSignal.timeout(input.timeoutMs ?? SHOWRUNNER_BINDING_TIMEOUT_MS)
		});
	} catch (error) {
		return failure(
			'probe_error',
			502,
			`The Showrunner binding probe failed: ${
				error instanceof Error ? error.message : String(error)
			}`
		);
	}

	if (response.status === 401) {
		return failure(
			'binding_authentication_required',
			401,
			'The Showrunner receiver rejected the bearer token.',
			{ upstreamStatus: 401 }
		);
	}
	if (response.status === 403) {
		return failure('probe_forbidden', 403, 'The Showrunner receiver refused the binding probe.', {
			upstreamStatus: 403
		});
	}
	if (response.status === 404 || response.status === 405) {
		return failure(
			'showrunner_binding_unavailable',
			404,
			'The Showrunner receiver does not expose /api/session-binding.',
			{ subReason: 'receiver_absent', upstreamStatus: response.status }
		);
	}
	if (response.status === 429) {
		return failure(
			'probe_rate_limited',
			429,
			'The Showrunner binding probe is rate limited; try again shortly.',
			{ upstreamStatus: 429 }
		);
	}
	if (response.status >= 500) {
		return failure(
			'probe_error',
			502,
			`The Showrunner receiver failed with HTTP ${response.status}.`,
			{ upstreamStatus: response.status }
		);
	}
	if (response.status !== 200) {
		return failure(
			'probe_error',
			502,
			`The Showrunner binding probe returned HTTP ${response.status}.`,
			{ upstreamStatus: response.status }
		);
	}

	let payload: unknown;
	try {
		payload = await readBoundedJsonBody(response, SHOWRUNNER_REMOTE_BODY_MAX_BYTES);
	} catch {
		return failure(
			'showrunner_binding_contract_mismatch',
			502,
			'The Showrunner receiver returned a body that is not a bounded JSON document.'
		);
	}
	try {
		return {
			ok: true,
			status: 200,
			binding: parseShowrunnerBinding(payload),
			checkedAt: new Date().toISOString()
		};
	} catch (error) {
		return failure(
			'showrunner_binding_contract_mismatch',
			502,
			error instanceof Error ? error.message : 'Showrunner binding contract mismatch.'
		);
	}
}

export type BindingProvenance = 'member' | 'none' | 'owner';

/**
 * The bound row's provenance. Never upgrades an owner fallback to `member`
 * (acceptance S4). The wire contract's `active` membership is a member unless
 * the role is `owner` or the binding fell back to the site owner.
 */
export function bindingProvenance(binding: ShowrunnerSessionBinding): BindingProvenance {
	if (!binding.authenticated) return 'none';
	if (binding.membershipStatus === 'none') return 'none';
	if (binding.ownerFallback) return 'owner';
	if (binding.role?.trim().toLowerCase() === 'owner') return 'owner';
	return binding.membershipStatus === 'active' ? 'member' : 'none';
}

export interface CatalogGatewayRow {
	did: string;
	slug: string;
	name: string;
	description: string;
	logoUrl: string | null;
}

export interface ShowrunnerCatalogSuccess {
	ok: true;
	rows: CatalogGatewayRow[];
	total: number;
	checkedAt: string;
}

export type ShowrunnerCatalogFailureClass =
	'authentication_required' | 'catalog_forbidden' | 'catalog_error' | 'catalog_unreachable';

export interface ShowrunnerCatalogFailure {
	ok: false;
	class: ShowrunnerCatalogFailureClass;
	status: number;
	message: string;
	upstreamStatus?: number;
	checkedAt: string;
}

export type ShowrunnerCatalogResult = ShowrunnerCatalogSuccess | ShowrunnerCatalogFailure;

export interface FetchShowrunnerCatalogInput {
	baseUrl: string;
	accessToken: string;
	fetchFn: typeof fetch;
	allowedOrigins?: readonly string[];
	timeoutMs?: number;
}

function catalogFailure(
	errorClass: ShowrunnerCatalogFailureClass,
	status: number,
	message: string,
	upstreamStatus?: number
): ShowrunnerCatalogFailure {
	return {
		ok: false,
		class: errorClass,
		status,
		message,
		...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
		checkedAt: new Date().toISOString()
	};
}

function parseCatalogRow(value: unknown): CatalogGatewayRow | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const did = stringField(record, 'did')?.trim() ?? '';
	const slug = stringField(record, 'slug')?.trim() ?? '';
	const name = stringField(record, 'name')?.trim() ?? '';
	if (!did || !slug || !name) return null;
	const description = stringField(record, 'description')?.trim() ?? '';
	const logo = record.logoUrl;
	return {
		did,
		slug,
		name,
		description,
		logoUrl: typeof logo === 'string' && logo.trim() ? logo.trim() : null
	};
}

/**
 * The gateway catalog read. Rows are display data only; membership is probed
 * separately against the bound Showrunner, never inferred from this list.
 */
export async function fetchShowrunnerCatalog(
	input: FetchShowrunnerCatalogInput
): Promise<ShowrunnerCatalogResult> {
	const token = input.accessToken.trim();
	if (!token) {
		return catalogFailure(
			'authentication_required',
			401,
			'A bearer token is required to read the Showrunner catalog.'
		);
	}
	const validated = validateBaseUrl(input.baseUrl, input.allowedOrigins);
	if (!validated.ok) {
		return catalogFailure('catalog_unreachable', 502, validated.message);
	}

	let response: Response;
	try {
		response = await input.fetchFn(`${validated.baseUrl}/api/showrunners`, {
			method: 'GET',
			headers: { accept: 'application/json', authorization: `Bearer ${token}` },
			redirect: 'error',
			cache: 'no-store',
			signal: AbortSignal.timeout(input.timeoutMs ?? SHOWRUNNER_CATALOG_TIMEOUT_MS)
		});
	} catch (error) {
		return catalogFailure(
			'catalog_unreachable',
			502,
			`The Showrunner catalog is unreachable: ${
				error instanceof Error ? error.message : String(error)
			}`
		);
	}

	if (response.status === 401) {
		return catalogFailure(
			'authentication_required',
			401,
			'The RIC gateway rejected the bearer token.',
			401
		);
	}
	if (response.status === 403) {
		return catalogFailure(
			'catalog_forbidden',
			403,
			'The RIC gateway refused the Showrunner catalog read.',
			403
		);
	}
	if (response.status >= 500) {
		return catalogFailure(
			'catalog_error',
			502,
			`The RIC gateway failed with HTTP ${response.status}.`,
			response.status
		);
	}
	if (response.status !== 200) {
		return catalogFailure(
			'catalog_error',
			502,
			`The RIC gateway returned HTTP ${response.status}.`,
			response.status
		);
	}

	let payload: unknown;
	try {
		payload = await readBoundedJsonBody(response, SHOWRUNNER_REMOTE_BODY_MAX_BYTES);
	} catch {
		return catalogFailure(
			'catalog_error',
			502,
			'The RIC gateway returned a body that is not a bounded JSON document.'
		);
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return catalogFailure('catalog_error', 502, 'The RIC gateway catalog contract is invalid.');
	}
	const record = payload as Record<string, unknown>;
	const data = record.data;
	if (record.success !== true || !data || typeof data !== 'object' || Array.isArray(data)) {
		return catalogFailure('catalog_error', 502, 'The RIC gateway catalog contract is invalid.');
	}
	const dataRecord = data as Record<string, unknown>;
	if (!Array.isArray(dataRecord.showrunners)) {
		return catalogFailure(
			'catalog_error',
			502,
			'The RIC gateway catalog has no showrunners array.'
		);
	}
	const rows: CatalogGatewayRow[] = [];
	for (const candidate of dataRecord.showrunners) {
		const row = parseCatalogRow(candidate);
		if (!row) {
			return catalogFailure(
				'catalog_error',
				502,
				'The RIC gateway catalog contains an invalid row.'
			);
		}
		rows.push(row);
	}
	const total =
		typeof dataRecord.total === 'number' && Number.isFinite(dataRecord.total)
			? dataRecord.total
			: rows.length;
	return { ok: true, rows, total, checkedAt: new Date().toISOString() };
}

export type CatalogProvenance = BindingProvenance | 'listed' | 'unreachable';

export interface CatalogShowrunner extends CatalogGatewayRow {
	provenance: CatalogProvenance;
	probeClass?: ShowrunnerBindingFailureClass;
}

export interface CatalogCoverage {
	total: number;
	bound: number;
	reachable: number;
	member: number;
	none: number;
	owner: number;
	listed: number;
	unreachable: number;
}

export interface CatalogProbeSummary {
	status: 'ok' | 'failed' | 'not_probed';
	class?: ShowrunnerBindingFailureClass;
	checkedAt?: string;
}

export interface MappedCatalog {
	showrunners: CatalogShowrunner[];
	coverage: CatalogCoverage;
	probe: CatalogProbeSummary;
	note: string;
	boundDid: string | null;
}

/**
 * Attach provenance to gateway rows.
 *
 * Only the bound Showrunner is reachable; every other row is `unreachable`,
 * never a fabricated membership. When the probe fails, the bound row stays
 * visible as `listed` with the probe class — a failed probe is never rendered
 * as `none`.
 */
export function mapCatalogRows(input: {
	rows: CatalogGatewayRow[];
	binding: ShowrunnerBindingResult | null;
	selection: ShowrunnerSelection | null;
}): MappedCatalog {
	const bindingDid = input.binding?.ok ? input.binding.binding.did.trim() : '';
	const boundDid = bindingDid || input.selection?.did?.trim() || null;
	const probe: CatalogProbeSummary = input.binding
		? input.binding.ok
			? { status: 'ok', checkedAt: input.binding.checkedAt }
			: {
					status: 'failed',
					class: input.binding.class,
					checkedAt: input.binding.checkedAt
				}
		: { status: 'not_probed' };

	const coverage: CatalogCoverage = {
		total: input.rows.length,
		bound: 0,
		reachable: 0,
		member: 0,
		none: 0,
		owner: 0,
		listed: 0,
		unreachable: 0
	};

	const showrunners = input.rows.map((row): CatalogShowrunner => {
		if (!boundDid || !areWebvhDidsEquivalent(row.did, boundDid)) {
			coverage.unreachable += 1;
			return { ...row, provenance: 'unreachable' };
		}
		coverage.bound += 1;
		if (!input.binding) {
			coverage.listed += 1;
			return { ...row, provenance: 'listed' };
		}
		if (input.binding.ok) {
			const provenance = bindingProvenance(input.binding.binding);
			coverage[provenance] += 1;
			if (provenance === 'member' || provenance === 'owner') coverage.reachable += 1;
			return { ...row, provenance };
		}
		coverage.listed += 1;
		return { ...row, provenance: 'listed', probeClass: input.binding.class };
	});

	const note = !input.binding
		? 'The Showrunner list is live; membership was not probed, so no row is claimed as a member.'
		: input.binding.ok
			? 'Membership is verified live only for the Showrunner this studio is bound to; every other catalog row is listed but not reachable from this build.'
			: `The Showrunner list is live, but membership could not be verified (${input.binding.class}); the bound row is listed, not confirmed, and no row is claimed as a member.`;

	return { showrunners, coverage, probe, note, boundDid };
}

/**
 * The local sidecar has no remote membership plane. It returns one honest
 * preview row (`source: 'preview'`), catalog-only, never a live membership.
 */
export function localPreviewCatalog(): MappedCatalog {
	const did = 'did:webvh:local:musicvideoshow';
	const row: CatalogShowrunner = {
		did,
		slug: 'local',
		name: 'Local Showrunner',
		description: 'Local sidecar preview — catalog data only, no live membership probe.',
		logoUrl: null,
		provenance: 'listed'
	};
	return {
		showrunners: [row],
		coverage: {
			total: 1,
			bound: 1,
			reachable: 0,
			member: 0,
			none: 0,
			owner: 0,
			listed: 1,
			unreachable: 0
		},
		probe: { status: 'not_probed' },
		note: 'Local preview catalog — the sidecar does not probe remote membership.',
		boundDid: did
	};
}

export interface EnvLocalsView {
	deploymentEnv?: StudioEnv;
	studioEnv?: SelectedEnv;
}

/**
 * Studio-owned data is deployment-bound. A binding-backed route may only run
 * when the selected remote plane is the deployment's own data plane:
 *
 *  - `dev` / `feature` deployments own the dev plane,
 *  - `prod` owns the prod plane,
 *  - `local` has no remote selection.
 *
 * A dev deployment that selects prod is a legitimate remote-plane read (the
 * catalog, identity), but it may not touch deployment-bound studio data.
 */
export function crossEnvDataplaneRefusal(
	locals: EnvLocalsView
): { error: 'cross_env_dataplane_refused'; message: string } | null {
	const deploymentEnv = locals.deploymentEnv;
	const studioEnv = locals.studioEnv;
	if (!deploymentEnv || deploymentEnv === 'local') return null;
	if (!studioEnv || studioEnv === 'local') return null;
	const dataPlane: SelectableEnv = deploymentEnv === 'prod' ? 'prod' : 'dev';
	if (studioEnv === dataPlane) return null;
	return {
		error: 'cross_env_dataplane_refused',
		message: `The selected ${studioEnv} plane cannot read this deployment's ${dataPlane} studio data.`
	};
}

/** The runtime-env view the hooks and route handlers share. */
export function runtimeEnvForEvent(event: {
	platform?: { env?: unknown };
}): Record<string, unknown> {
	const platformEnv = (
		event.platform?.env && typeof event.platform.env === 'object' ? event.platform.env : {}
	) as Record<string, unknown>;
	// Dev parity with hooks: the Vite dev server's per-process env wins so the
	// three-plane harness can point at a loopback stub. Built Workers never
	// take this path.
	return (
		import.meta.env.DEV ? mergeDefinedRuntimeEnv(platformEnv, privateEnv) : platformEnv
	) as Record<string, unknown>;
}

/**
 * Resolve the remote plane for the selected environment. `null` means the
 * deployment is local and has no remote plane by design.
 */
export function resolvePlaneForLocals(
	locals: EnvLocalsView,
	runtimeEnv: Record<string, unknown>
): RemotePlane | null {
	if (!locals.deploymentEnv || locals.deploymentEnv === 'local') return null;
	// `feature` is a deployment label, not a remote plane: it always resolves to
	// dev. A missing selection follows the deployment's own plane.
	const selectedEnv: SelectedEnv =
		locals.studioEnv ?? (locals.deploymentEnv === 'prod' ? 'prod' : 'dev');
	return resolveRemotePlane(selectedEnv, locals.deploymentEnv, runtimeEnv);
}

/** The origin allowlist for the plane actually selected. */
export function planeOrigins(
	plane: RemotePlane,
	extraAllowedOrigins: unknown = typeof process !== 'undefined'
		? process.env.SHOWRUNNER_ALLOWED_ORIGINS
		: undefined
): readonly string[] {
	const merged = new Set(PLANE_ORIGINS[plane.target]);
	for (const extra of parseExtraShowrunnerOrigins(extraAllowedOrigins)) {
		merged.add(extra);
	}
	return Array.from(merged);
}
