// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Client-safe types for the environment badge, sign-in panel and Showrunner
 * picker. Nothing here imports `$lib/server`: the browser receives these shapes
 * as JSON from the layout load and the proxy routes.
 */

/** The resolved deployment environment (layout `studioEnv`). */
export type SelectedStudioEnv = 'local' | 'dev' | 'prod';

/** The deployment label (layout `deploymentEnv`). */
export type DeploymentStudioEnv = 'local' | 'feature' | 'dev' | 'prod';

/**
 * A site as the publish-safe directory reports it. Archived sites never reach
 * this shape — the directory is active-only.
 */
export type SiteAddressState = 'ready' | 'missing' | 'invalid';

export interface ShowrunnerSite {
	siteDid: string;
	siteSlug: string;
	name: string;
	domain: string;
	siteOrigin: string;
	addressState: SiteAddressState;
}

/** List-render provenance. Membership is never probed during list render. */
export type ShowrunnerProvenance = 'selectable' | 'listed';

export interface ShowrunnerRow {
	did: string;
	slug: string;
	name: string;
	description: string;
	logoUrl: string | null;
	sites: ShowrunnerSite[];
	addressable: boolean;
	provenance: ShowrunnerProvenance;
}

export interface CatalogCoverage {
	total: number;
	addressable: number;
	listed: number;
}

export interface CatalogSuccess {
	ok: true;
	source: string;
	env: string | null;
	showrunners: ShowrunnerRow[];
	total: number;
	coverage: CatalogCoverage;
	note: string;
	/** Present on the local preview plane; never an address. */
	catalogSource?: string;
}

export interface CatalogFailure {
	ok: false;
	error: string;
	message: string;
	status?: number;
}

export type CatalogResponse = CatalogSuccess | CatalogFailure;

/** The tenant binding contract (`showrunner-session-binding/1`). */
export interface BindingSuccess {
	ok: true;
	schemaVersion: string;
	authenticated: true;
	actorId: string;
	sub: string;
	email: string;
	did: string;
	siteDid: string;
	role: string | null;
	membershipStatus: 'active' | 'none';
	ownerFallback: boolean;
	resolvedAt: string;
	source: string;
	checkedAt?: string;
}

export interface BindingFailure {
	ok: false;
	error?: string;
	class?: string;
	message: string;
	status?: number;
}

export type BindingResponse = BindingSuccess | BindingFailure;

/**
 * A selection as the picker reports it back to the shell. The server cookie is
 * `{did, slug}` only — `siteSlug`/`siteLabel` are ephemeral display hints, never
 * an address.
 */
export interface SelectionView {
	did: string;
	slug: string;
	name: string;
	siteSlug?: string | null;
	siteLabel?: string | null;
}

/** The server-owned selection (cookie v2) plus display hints. */
export interface StudioSelection {
	did: string;
	slug: string;
	siteDid?: string | null;
	siteSlug?: string | null;
	siteLabel?: string | null;
}

export interface SelectSuccess {
	ok: true;
	selection: { did: string; slug: string };
	site: { siteDid: string; siteSlug: string; siteOrigin: string };
	binding: BindingSuccess;
}

export interface SelectFailure {
	ok: false;
	error: string;
	message: string;
	status?: number;
	probe_class?: string;
}

export type SelectResponse = SelectSuccess | SelectFailure;
