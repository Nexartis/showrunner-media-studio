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

/** A selection as the picker reports it back to the shell. */
export interface SelectionView {
	did: string;
	slug: string;
	siteDid: string;
	name: string;
}

/** Provenance values served by `GET /api/showrunners`. */
export type ShowrunnerProvenance = 'unreachable' | 'listed' | 'member' | 'none' | 'owner';

export interface ShowrunnerRow {
	did: string;
	slug: string;
	name: string;
	description: string;
	logoUrl: string | null;
	provenance: ShowrunnerProvenance;
	probeClass?: string;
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

export interface CatalogProbe {
	status: 'ok' | 'failed' | 'not_probed';
	class?: string;
	checkedAt?: string;
}

export interface CatalogSuccess {
	ok: true;
	source: 'live' | 'preview';
	catalogSource: string;
	env: string | null;
	showrunners: ShowrunnerRow[];
	total: number;
	coverage: CatalogCoverage;
	probe: CatalogProbe;
	note: string;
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

export interface SelectSuccess {
	ok: true;
	selection: { did: string; slug: string; siteDid: string };
	binding: BindingSuccess;
}

export interface SelectFailure {
	ok: false;
	error: string;
	message: string;
	status?: number;
}

export type SelectResponse = SelectSuccess | SelectFailure;
