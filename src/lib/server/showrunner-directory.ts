// SPDX-License-Identifier: MIT
/**
 * The ONE gateway site directory for the Studio.
 *
 * `GET {ricGatewayUrl}/api/sites` is the active-only, publish-safe site
 * directory: every row carries the Showrunner identity and, when the site has a
 * custom domain, its public address. `/api/showrunners` supplies the display
 * names. The two are merged by Showrunner DID (then slug) into one row per
 * active Showrunner.
 *
 * Security: the directory is the only source of a fetch target. A domain is
 * validated into an origin before it is exposed or fetched — https only, no
 * port beyond 443, no userinfo/query/fragment/path, an ASCII FQDN with at least
 * one dot, never an IP literal, and never a local/private namespace. Nothing
 * here probes a site: membership is checked on selection, never during list
 * rendering.
 */
import { areWebvhDidsEquivalent, didEquivalenceKey } from '../did/ocme-did';
import type { CatalogGatewayRow } from './showrunner-binding';

export const SHOWRUNNER_DIRECTORY_TIMEOUT_MS = 8_000;
export const SHOWRUNNER_DIRECTORY_MAX_BODY_BYTES = 256 * 1024;

export type SiteAddressState = 'ready' | 'missing' | 'invalid';
export type ShowrunnerProvenance = 'selectable' | 'listed';

export interface DirectorySiteRow {
	siteDid: string;
	showrunnerDid: string;
	showrunnerSlug: string;
	siteSlug: string;
	name: string;
	characterBadgeName: string | null;
	characterBadgeLabel: string | null;
	domain: string | null;
	status: string;
}

export interface ShowrunnerSite {
	siteDid: string;
	siteSlug: string;
	name: string;
	domain: string | null;
	siteOrigin: string | null;
	addressState: SiteAddressState;
}

export interface DirectoryShowrunner {
	did: string;
	slug: string;
	name: string;
	description: string;
	logoUrl: string | null;
	sites: ShowrunnerSite[];
	addressable: boolean;
	provenance: ShowrunnerProvenance;
}

export interface DirectoryCoverage {
	total: number;
	addressable: number;
	listed: number;
}

export interface DirectoryView {
	showrunners: DirectoryShowrunner[];
	coverage: DirectoryCoverage;
	note: string;
}

export type DirectoryFailureClass =
	| 'authentication_required'
	| 'directory_forbidden'
	| 'directory_error'
	| 'directory_unreachable';

export interface DirectorySuccess {
	ok: true;
	rows: DirectorySiteRow[];
	total: number;
	checkedAt: string;
}

export interface DirectoryFailure {
	ok: false;
	/** Machine-readable class. `code` is a compatibility alias. */
	class: DirectoryFailureClass;
	code: DirectoryFailureClass;
	status: number;
	message: string;
	upstreamStatus?: number;
	checkedAt: string;
}

export type DirectoryResult = DirectorySuccess | DirectoryFailure;

export interface FetchShowrunnerDirectoryInput {
	baseUrl: string;
	accessToken: string;
	fetchFn: typeof fetch;
	allowedOrigins?: readonly string[];
	timeoutMs?: number;
}

const IPV4_LABEL_RE = /^(?:0x[0-9a-f]+|[0-9]+)$/u;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u;
const DENIED_SUFFIXES = ['.local', '.internal', '.arpa', '.test'] as const;

type HostValidation = { ok: true; host: string } | { ok: false; message: string };

/**
 * Validate an FQDN hostname in its ASCII form. Rejected in every representation:
 * IP literals (dotted, decimal, hex, octal, IPv6), single-label hosts,
 * localhost/private namespaces, and anything outside the LDH alphabet.
 */
function validateHostname(hostname: string): HostValidation {
	const host = hostname.trim().toLowerCase();
	if (!host) return { ok: false, message: 'The site domain is empty.' };
	if (host.startsWith('[') || host.includes(':')) {
		return { ok: false, message: 'The site domain must not be an IPv6 literal.' };
	}
	// `new URL` IDNA-converts to ASCII, but a raw non-ASCII label still refuses.
	for (const char of host) {
		const code = char.codePointAt(0) ?? 0;
		if (code > 0x7f) return { ok: false, message: 'The site domain must be an ASCII FQDN.' };
	}
	if (host.length > 253) return { ok: false, message: 'The site domain is too long.' };
	const labels = host.split('.');
	if (labels.length < 2) {
		return { ok: false, message: 'The site domain must be a fully qualified domain name.' };
	}
	if (labels.every((label) => IPV4_LABEL_RE.test(label))) {
		return { ok: false, message: 'The site domain must not be an IP literal.' };
	}
	for (const label of labels) {
		if (!label || label.length > 63 || !LABEL_RE.test(label)) {
			return { ok: false, message: 'The site domain has an invalid DNS label.' };
		}
	}
	if (host === 'localhost' || host.endsWith('.localhost')) {
		return { ok: false, message: 'The site domain must not be localhost.' };
	}
	for (const suffix of DENIED_SUFFIXES) {
		if (host.endsWith(suffix)) {
			return { ok: false, message: `The site domain must not use the ${suffix} namespace.` };
		}
	}
	return { ok: true, host };
}

export type SiteOriginValidation = { ok: true; origin: string; host: string } | { ok: false; message: string };

/**
 * Validate a full site ORIGIN (scheme + host, nothing else) before any fetch.
 * `siteOrigin` is derived from the directory `domain`, then re-validated here so
 * the value that reaches `fetch` has exactly one shape.
 */
export function validateSiteOrigin(raw: unknown): SiteOriginValidation {
	if (typeof raw !== 'string' || !raw.trim()) {
		return { ok: false, message: 'A site origin is required.' };
	}
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return { ok: false, message: 'The site origin is not an absolute URL.' };
	}
	if (url.protocol !== 'https:') {
		return { ok: false, message: 'The site origin must use https.' };
	}
	if (url.port) {
		return { ok: false, message: 'The site origin must use the default https port.' };
	}
	if (url.username || url.password) {
		return { ok: false, message: 'The site origin must not carry userinfo.' };
	}
	if (url.search || url.hash) {
		return { ok: false, message: 'The site origin must not carry a query or fragment.' };
	}
	if (url.pathname !== '' && url.pathname !== '/') {
		return { ok: false, message: 'The site origin must not carry a path.' };
	}
	const host = validateHostname(url.hostname);
	if (!host.ok) return host;
	return { ok: true, origin: url.origin, host: host.host };
}

export type SiteAddressResolution =
	| { state: 'ready'; domain: string; siteOrigin: string }
	| { state: 'missing' }
	| { state: 'invalid'; message: string };

/**
 * Derive an origin from a directory `domain`. Missing/blank is `missing`;
 * anything that does not validate as a bare FQDN is `invalid` and exposes no
 * origin at all, so an invalid row is never fetchable.
 */
export function resolveSiteAddress(domain: string | null | undefined): SiteAddressResolution {
	if (typeof domain !== 'string' || !domain.trim()) return { state: 'missing' };
	const raw = domain.trim();
	const validated = validateSiteOrigin(`https://${raw}`);
	if (!validated.ok) return { state: 'invalid', message: validated.message };
	return { state: 'ready', domain: raw, siteOrigin: validated.origin };
}

/** Backwards-friendly alias: derive + validate in one call. */
export const deriveSiteOrigin = resolveSiteAddress;

function boundedString(value: unknown, maxChars: number): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > maxChars) return undefined;
	return trimmed;
}

function optionalString(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed ? trimmed : null;
}

function parseDirectorySiteRow(value: unknown): DirectorySiteRow | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const siteDid = boundedString(record.site_did, 2048);
	const showrunnerDid = boundedString(record.showrunner_did, 2048);
	const showrunnerSlug = boundedString(record.showrunner_slug, 128);
	const siteSlug = boundedString(record.site_slug, 128);
	const name = boundedString(record.name, 300);
	if (!siteDid || !showrunnerDid || !showrunnerSlug || !siteSlug || !name) return null;
	const domainRaw = record.domain;
	if (domainRaw !== undefined && domainRaw !== null && typeof domainRaw !== 'string') return null;
	const status = typeof record.status === 'string' ? record.status.trim() : '';
	if (!status) return null;
	return {
		siteDid,
		showrunnerDid,
		showrunnerSlug,
		siteSlug,
		name,
		characterBadgeName: optionalString(record.character_badge_name),
		characterBadgeLabel: optionalString(record.character_badge_label),
		domain: optionalString(domainRaw),
		status
	};
}

function directoryFailure(
	errorClass: DirectoryFailureClass,
	status: number,
	message: string,
	upstreamStatus?: number
): DirectoryFailure {
	return {
		ok: false,
		class: errorClass,
		code: errorClass,
		status,
		message,
		...(upstreamStatus !== undefined ? { upstreamStatus } : {}),
		checkedAt: new Date().toISOString()
	};
}

function validateDirectoryBaseUrl(
	raw: string,
	allowedOrigins?: readonly string[]
): { ok: true; baseUrl: string } | { ok: false; message: string } {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, message: 'A gateway base URL is required.' };
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return { ok: false, message: 'The gateway base URL is not an absolute URL.' };
	}
	// Dev-only parity with studio-env: the three-plane harness targets a
	// loopback stub. A built Worker is always `DEV === false`.
	const devLoopback =
		import.meta.env.DEV &&
		url.protocol === 'http:' &&
		(url.hostname === '127.0.0.1' || url.hostname === 'localhost');
	if (url.protocol !== 'https:' && !devLoopback) {
		return { ok: false, message: 'The gateway base URL must use https.' };
	}
	if (url.username || url.password) {
		return { ok: false, message: 'The gateway base URL must not carry userinfo.' };
	}
	if (url.search || url.hash) {
		return { ok: false, message: 'The gateway base URL must not carry a query or fragment.' };
	}
	if (allowedOrigins && !allowedOrigins.includes(url.origin) && !devLoopback) {
		return { ok: false, message: 'The gateway base URL origin is not allowlisted for the plane.' };
	}
	const path = url.pathname.replace(/\/+$/u, '');
	return { ok: true, baseUrl: `${url.origin}${path}` };
}

/**
 * Read a JSON response under a hard byte cap. `Content-Length` is checked
 * before the body materializes, and the decoded byte count is checked again.
 */
export async function readBoundedJsonResponse(
	response: Response,
	maxBytes: number,
	{ firstRecord = false }: { firstRecord?: boolean } = {}
): Promise<unknown> {
	const declaredHeader = response.headers.get('content-length');
	if (declaredHeader !== null && /^\d+$/u.test(declaredHeader.trim())) {
		if (Number(declaredHeader) > maxBytes) throw new Error('response body too large');
	}
	const text = await response.text();
	if (new TextEncoder().encode(text).byteLength > maxBytes) {
		throw new Error('response body too large');
	}
	return JSON.parse(firstRecord ? text.trimStart().split('\n', 1)[0] : text) as unknown;
}

/**
 * The gateway site-directory read. Active rows only; a malformed row refuses the
 * whole read rather than silently disappearing.
 */
export async function fetchShowrunnerDirectory(
	input: FetchShowrunnerDirectoryInput
): Promise<DirectoryResult> {
	const token = input.accessToken.trim();
	if (!token) {
		return directoryFailure(
			'authentication_required',
			401,
			'A bearer token is required to read the Showrunner directory.'
		);
	}
	const validated = validateDirectoryBaseUrl(input.baseUrl, input.allowedOrigins);
	if (!validated.ok) {
		return directoryFailure('directory_unreachable', 502, validated.message);
	}

	let response: Response;
	try {
		response = await input.fetchFn(`${validated.baseUrl}/api/sites`, {
			method: 'GET',
			headers: { accept: 'application/json', authorization: `Bearer ${token}` },
			redirect: 'error',
			cache: 'no-store',
			signal: AbortSignal.timeout(input.timeoutMs ?? SHOWRUNNER_DIRECTORY_TIMEOUT_MS)
		});
	} catch (error) {
		return directoryFailure(
			'directory_unreachable',
			502,
			`The Showrunner directory is unreachable: ${
				error instanceof Error ? error.message : String(error)
			}`
		);
	}

	if (response.status === 401) {
		return directoryFailure(
			'authentication_required',
			401,
			'The RIC gateway rejected the bearer token.',
			401
		);
	}
	if (response.status === 403) {
		return directoryFailure(
			'directory_forbidden',
			403,
			'The RIC gateway refused the Showrunner directory read.',
			403
		);
	}
	if (response.status >= 500) {
		return directoryFailure(
			'directory_error',
			502,
			`The RIC gateway failed with HTTP ${response.status}.`,
			response.status
		);
	}
	if (response.status !== 200) {
		return directoryFailure(
			'directory_error',
			502,
			`The RIC gateway returned HTTP ${response.status}.`,
			response.status
		);
	}

	let payload: unknown;
	try {
		payload = await readBoundedJsonResponse(response, SHOWRUNNER_DIRECTORY_MAX_BODY_BYTES);
	} catch {
		return directoryFailure(
			'directory_error',
			502,
			'The RIC gateway returned a directory body that is not usable JSON.'
		);
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return directoryFailure('directory_error', 502, 'The directory contract is invalid.');
	}
	const record = payload as Record<string, unknown>;
	const data = record.data;
	if (record.success !== true || !data || typeof data !== 'object' || Array.isArray(data)) {
		return directoryFailure('directory_error', 502, 'The directory contract is invalid.');
	}
	const dataRecord = data as Record<string, unknown>;
	if (!Array.isArray(dataRecord.sites)) {
		return directoryFailure('directory_error', 502, 'The directory has no sites array.');
	}
	const rows: DirectorySiteRow[] = [];
	for (const candidate of dataRecord.sites) {
		const row = parseDirectorySiteRow(candidate);
		if (!row) {
			return directoryFailure('directory_error', 502, 'The directory contains an invalid row.');
		}
		if (row.status !== 'active') continue;
		rows.push(row);
	}
	const total =
		typeof dataRecord.total === 'number' && Number.isFinite(dataRecord.total)
			? dataRecord.total
			: rows.length;
	return { ok: true, rows, total, checkedAt: new Date().toISOString() };
}

function toShowrunnerSite(row: DirectorySiteRow): ShowrunnerSite {
	const address = resolveSiteAddress(row.domain);
	return {
		siteDid: row.siteDid,
		siteSlug: row.siteSlug,
		name: row.name,
		domain: row.domain,
		siteOrigin: address.state === 'ready' ? address.siteOrigin : null,
		addressState: address.state
	};
}

function finalizeEntry(entry: DirectoryShowrunner): DirectoryShowrunner {
	entry.sites.sort(compareSites);
	entry.addressable = entry.sites.some((site) => site.addressState === 'ready');
	entry.provenance = entry.addressable ? 'selectable' : 'listed';
	return entry;
}

function compareSites(left: ShowrunnerSite, right: ShowrunnerSite): number {
	const rank = (site: ShowrunnerSite): number => (site.addressState === 'ready' ? 0 : 1);
	const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
	return (
		rank(left) - rank(right) ||
		compare(left.domain ?? '', right.domain ?? '') ||
		compare(left.siteSlug, right.siteSlug) ||
		compare(left.siteDid, right.siteDid)
	);
}

function compareShowrunners(left: DirectoryShowrunner, right: DirectoryShowrunner): number {
	const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
	return (
		compare(left.name.toLowerCase(), right.name.toLowerCase()) ||
		compare(left.slug.toLowerCase(), right.slug.toLowerCase()) ||
		compare(left.did, right.did)
	);
}

/**
 * Merge the site directory with the gateway names into one row per active
 * Showrunner. A Showrunner with no addressable site stays listed (`selectable`
 * is false); a Showrunner known only by its sites is still listed.
 */
export function mergeShowrunnerDirectory(
	sites: readonly DirectorySiteRow[],
	names: readonly CatalogGatewayRow[]
): DirectoryView {
	const byDid = new Map<string, DirectoryShowrunner>();
	const bySlug = new Map<string, DirectoryShowrunner>();

	const register = (entry: DirectoryShowrunner): DirectoryShowrunner => {
		byDid.set(didEquivalenceKey(entry.did), entry);
		if (!bySlug.has(entry.slug)) bySlug.set(entry.slug, entry);
		return entry;
	};

	for (const name of names) {
		if (byDid.has(didEquivalenceKey(name.did))) continue;
		register({
			did: name.did,
			slug: name.slug,
			name: name.name,
			description: name.description,
			logoUrl: name.logoUrl,
			sites: [],
			addressable: false,
			provenance: 'listed'
		});
	}

	for (const site of sites) {
		let entry = byDid.get(didEquivalenceKey(site.showrunnerDid)) ?? bySlug.get(site.showrunnerSlug);
		if (!entry) {
			entry = register({
				did: site.showrunnerDid,
				slug: site.showrunnerSlug,
				name: site.name,
				description: '',
				logoUrl: null,
				sites: [],
				addressable: false,
				provenance: 'listed'
			});
		}
		if (entry.sites.some((existing) => areWebvhDidsEquivalent(existing.siteDid, site.siteDid))) {
			continue;
		}
		entry.sites.push(toShowrunnerSite(site));
	}

	const showrunners = Array.from(byDid.values()).map(finalizeEntry);
	showrunners.sort(compareShowrunners);

	const addressable = showrunners.filter((row) => row.addressable).length;
	const total = showrunners.length;
	const note =
		total === 0
			? 'The selected environment returned no active Showrunners.'
			: addressable === total
				? 'Every active Showrunner has a public HTTPS site address; membership is checked when you select one.'
				: `${addressable} of ${total} active Showrunners have a public HTTPS site address; membership is checked when you select one.`;

	return {
		showrunners,
		coverage: { total, addressable, listed: total - addressable },
		note
	};
}

/**
 * One Showrunner's entry from the site rows alone (identity + sites). The
 * binding/select/command routes need only the sites for the selected DID; the
 * merged view adds gateway names for the picker.
 */
export function directoryEntryFromSites(
	sites: readonly DirectorySiteRow[],
	did: string
): DirectoryShowrunner | null {
	const needle = did.trim();
	const rows = sites.filter((row) => areWebvhDidsEquivalent(row.showrunnerDid, needle));
	if (rows.length === 0) return null;
	const first = rows[0];
	const entry: DirectoryShowrunner = {
		did: first.showrunnerDid,
		slug: first.showrunnerSlug,
		name: first.name,
		description: '',
		logoUrl: null,
		sites: [],
		addressable: false,
		provenance: 'listed'
	};
	for (const row of rows) {
		if (entry.sites.some((site) => areWebvhDidsEquivalent(site.siteDid, row.siteDid))) continue;
		entry.sites.push(toShowrunnerSite(row));
	}
	return finalizeEntry(entry);
}

/** The local sidecar has no remote directory: one honest preview row. */
export function localPreviewDirectory(): DirectoryView {
	return {
		showrunners: [
			{
				did: 'did:webvh:local:musicvideoshow',
				slug: 'local',
				name: 'Local Showrunner',
				description: 'Local sidecar preview — no remote site directory.',
				logoUrl: null,
				sites: [],
				addressable: false,
				provenance: 'listed'
			}
		],
		coverage: { total: 1, addressable: 0, listed: 1 },
		note: 'Local preview — the sidecar has no remote Showrunner directory.'
	};
}

export type SiteResolutionErrorClass = 'site_address_missing' | 'site_address_invalid';

export interface ReadyShowrunnerSite extends ShowrunnerSite {
	siteOrigin: string;
	addressState: 'ready';
}

export type SiteResolution =
	| { ok: true; site: ReadyShowrunnerSite }
	| { ok: false; class: SiteResolutionErrorClass; message: string };

/**
 * Resolve the site to operate. A supplied `siteSlug` is honoured only when it
 * belongs to this Showrunner; otherwise the first ready site wins (the merged
 * list is already domain-first). A failed address class is never a probe error.
 */
export function resolveShowrunnerSite(
	entry: DirectoryShowrunner,
	siteSlug?: string | null
): SiteResolution {
	const requested = typeof siteSlug === 'string' ? siteSlug.trim() : '';
	if (requested) {
		const site = entry.sites.find((candidate) => candidate.siteSlug === requested);
		if (!site) {
			return {
				ok: false,
				class: 'site_address_missing',
				message: 'The requested site is not in the Showrunner directory.'
			};
		}
		if (site.addressState === 'invalid') {
			return {
				ok: false,
				class: 'site_address_invalid',
				message: 'The requested site has an invalid public address.'
			};
		}
		if (site.addressState !== 'ready' || !site.siteOrigin) {
			return {
				ok: false,
				class: 'site_address_missing',
				message: 'The requested site has no public address.'
			};
		}
		return { ok: true, site: { ...site, siteOrigin: site.siteOrigin, addressState: 'ready' } };
	}

	const ready = entry.sites.find((site) => site.addressState === 'ready' && Boolean(site.siteOrigin));
	if (ready?.siteOrigin) {
		return { ok: true, site: { ...ready, siteOrigin: ready.siteOrigin, addressState: 'ready' } };
	}
	if (entry.sites.length > 0 && entry.sites.every((site) => site.addressState === 'invalid')) {
		return {
			ok: false,
			class: 'site_address_invalid',
			message: 'Every active site for this Showrunner has an invalid public address.'
		};
	}
	return {
		ok: false,
		class: 'site_address_missing',
		message: 'This Showrunner has no active site with a public address.'
	};
}

export function findDirectoryShowrunner(
	view: DirectoryView,
	did: string
): DirectoryShowrunner | null {
	const needle = did.trim();
	return view.showrunners.find((row) => areWebvhDidsEquivalent(row.did, needle)) ?? null;
}
