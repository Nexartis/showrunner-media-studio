// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Pure copy + decision helpers for the environment surface.
 *
 * Every operator-visible string the badge, switcher, sign-in panel and picker
 * render lives here so the copy can be asserted without a browser and the
 * components stay presentation-only. No raw colours or radii are defined here.
 */
import type {
	BindingSuccess,
	CatalogCoverage,
	DeploymentStudioEnv,
	SelectedStudioEnv,
	ShowrunnerRow,
	ShowrunnerSite
} from './types';

export type EnvBadgeText = 'LOCAL' | 'DEV' | 'PROD';

/** The three-character badge label. A `feature` deployment reports DEV. */
export function envBadgeLabel(studioEnv: SelectedStudioEnv): EnvBadgeText {
	if (studioEnv === 'local') return 'LOCAL';
	if (studioEnv === 'prod') return 'PROD';
	return 'DEV';
}

/** The full plane name used in aria labels and dialogs. */
export function envPlaneName(studioEnv: SelectedStudioEnv): string {
	if (studioEnv === 'local') return 'Local workspace';
	if (studioEnv === 'prod') return 'Production';
	return 'Development';
}

/**
 * `aria-label` for the badge: the plane plus the sign-in state. Never the
 * live-region status text, and never a bare colour.
 */
export function envBadgeAriaLabel(input: {
	studioEnv: SelectedStudioEnv;
	deploymentEnv: DeploymentStudioEnv;
	authenticated: boolean;
}): string {
	const plane = envPlaneName(input.studioEnv);
	const deployed =
		input.deploymentEnv === 'feature' && input.studioEnv !== 'local'
			? ' (feature deployment, dev plane)'
			: '';
	const signIn = input.authenticated ? 'signed in' : 'signed out';
	return `${plane}${deployed} · ${signIn}`;
}

export const SIGN_IN_COPY = {
	title: 'Sign in for Showrunner',
	body: (env: EnvBadgeText) =>
		`Local projects stay available. Signing in adds the ${env} Showrunner catalog, live reads, and team writes.`,
	emailLabel: 'Work email',
	primary: 'Email me a sign-in link',
	secondary: 'Open the full sign-in page'
} as const;

/** The exact environment-switch boundary copy (cleared / kept / target catalog). */
export const SWITCHER_COPY = {
	title: 'Switch environment',
	cleared: ['session', 'Showrunner selection', 'site'] as const,
	kept: ['local projects on this machine'] as const,
	targetCatalog: 'The target plane has its own Showrunner catalog.',
	boundary:
		'Cleared: session, Showrunner selection and site. Kept: local projects on this machine. The target plane has its own Showrunner catalog.',
	confirm: 'Switch environment',
	cancel: 'Cancel',
	typedConfirmation: 'Type prod to confirm',
	typedHint: 'Dev → Prod clears this session and switches to the production plane.',
	pinned: 'This feature deployment is pinned to the dev remote plane.',
	targetLabel: 'Target plane',
	originLabel: 'Studio origin'
} as const;

/** Copy deck for the Showrunner picker (Board round 2 UX, approved 2026-11-14). */
export const PICKER_COPY = {
	title: 'Choose the Showrunner to work in',
	eyebrow: 'Showrunner',
	searchLabel: 'Search Showrunners',
	searchPlaceholder: 'Search name, slug or DID',
	membershipNotChecked: 'Membership not checked',
	noPublicAddress: 'No public address',
	noAddressReason:
		'This Showrunner has no active site with a public address, so Studio cannot operate it. Its owner must add a custom domain in the Registry.',
	siteStepTitle: 'Choose the site',
	siteStepBody:
		'This Showrunner has more than one site with a public address. Membership is checked against the site you choose.',
	ready: 'Ready',
	back: 'Back',
	close: 'Close',
	retry: 'Retry',
	notMember: 'Not a member',
	siteOwner: 'Site owner',
	checking: (siteLabel: string) => `Checking membership at ${siteLabel}…`,
	member: (checkedAt: string) => `Member · checked ${checkedAt}`,
	checkFailed: (reason: string) => `Couldn't check — ${reason}`,
	failedTitle: 'The membership check failed',
	coverageUnavailable: 'Coverage is unavailable until the catalog is read.'
} as const;

const PROBE_CLASS_COPY: Record<string, string> = {
	probe_error: 'Showrunner did not respond',
	showrunner_binding_unavailable: 'Showrunner has no binding endpoint',
	binding_authentication_required: 'the sign-in was rejected',
	probe_forbidden: 'the Showrunner refused the check',
	showrunner_binding_contract_mismatch: 'the Showrunner returned an unexpected response',
	probe_rate_limited: 'the Showrunner rate-limited the check',
	selection_binding_mismatch: 'the binding changed',
	site_address_missing: 'the site has no public address',
	site_address_invalid: 'the site address is invalid',
	membership_denied: 'no membership'
};

/** Human sentence for a probe failure class. Never collapses to "Not a member". */
export function probeClassCopy(probeClass: string): string {
	return PROBE_CLASS_COPY[probeClass] ?? 'the check failed';
}

/** A definitive authorization answer, never a transport failure. */
export function isMembershipDenial(probeClass: string | undefined): boolean {
	return probeClass === 'membership_denied';
}

export interface ProvenanceChip {
	label: string;
	tone: 'ok' | 'warn' | 'danger' | 'muted';
	selectable: boolean;
	/** The raw machine class, rendered only as the chip `title`. */
	rawClass?: string;
}

/** `HH:MM UTC` from a strict ISO timestamp; never invents a time. */
export function formatCheckedAt(iso: string | undefined): string {
	if (!iso) return 'unknown time';
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return 'unknown time';
	const hh = String(date.getUTCHours()).padStart(2, '0');
	const mm = String(date.getUTCMinutes()).padStart(2, '0');
	return `${hh}:${mm} UTC`;
}

/**
 * The list-render chip. Membership is NOT probed during list render, so the
 * only honest values are "Membership not checked" (address known) and
 * "No public address" (domainless/invalid).
 */
export function provenanceChip(
	row: Pick<ShowrunnerRow, 'provenance' | 'addressable'>
): ProvenanceChip {
	if (row.provenance === 'selectable' && row.addressable) {
		return { label: PICKER_COPY.membershipNotChecked, tone: 'muted', selectable: true };
	}
	return { label: PICKER_COPY.noPublicAddress, tone: 'warn', selectable: false };
}

/** The post-selection membership chip, derived from the binding. */
export function membershipChip(
	binding: Pick<BindingSuccess, 'membershipStatus' | 'ownerFallback' | 'role' | 'resolvedAt'>,
	checkedAt?: string
): ProvenanceChip {
	if (binding.ownerFallback || binding.role === 'owner') {
		return { label: PICKER_COPY.siteOwner, tone: 'ok', selectable: true };
	}
	if (binding.membershipStatus === 'active') {
		return {
			label: PICKER_COPY.member(formatCheckedAt(binding.resolvedAt ?? checkedAt)),
			tone: 'ok',
			selectable: true
		};
	}
	return { label: PICKER_COPY.notMember, tone: 'danger', selectable: false };
}

/**
 * The post-selection check failure. The class is NEVER in the visible label —
 * it moves to `title` — so the chip stays readable and clamps to two lines.
 */
export function failureChip(probeClass: string | undefined): ProvenanceChip {
	const rawClass = probeClass || 'probe_error';
	return {
		label: PICKER_COPY.checkFailed(probeClassCopy(rawClass)),
		tone: 'warn',
		selectable: false,
		rawClass
	};
}

/** Sites the studio may address (the directory is active-only). */
export function readySites(row: Pick<ShowrunnerRow, 'sites'>): ShowrunnerSite[] {
	return row.sites.filter((site) => site.addressState === 'ready');
}

/** The site step is used only when a showrunner has more than one ready site. */
export function hasSiteStep(row: Pick<ShowrunnerRow, 'sites'>): boolean {
	return readySites(row).length > 1;
}

/**
 * `siteLabel` = a unique site name, else the site slug, else the domain. A
 * duplicated name is not an identifier, so those rows fall through to the slug.
 */
export function siteLabelFor(
	row: Pick<ShowrunnerRow, 'sites'>,
	site: ShowrunnerSite
): string {
	const name = site.name.trim();
	const uniqueName =
		name !== '' && row.sites.filter((candidate) => candidate.name.trim() === name).length === 1;
	if (uniqueName) return name;
	if (site.siteSlug.trim()) return site.siteSlug.trim();
	if (site.domain.trim()) return site.domain.trim();
	return site.siteDid;
}

/** The compact site token on a Showrunner row: `1 site · domain` / `N sites`. */
export function siteToken(row: Pick<ShowrunnerRow, 'sites'>): string {
	const sites = row.sites;
	if (sites.length === 0) return 'No active site';
	if (sites.length > 1) return `${sites.length} sites`;
	const domain = sites[0]?.domain.trim();
	return `1 site · ${domain || 'no public address'}`;
}

/** Domain-first order: ready+domain, ready, then addressless; name tiebreak. */
export function sortSitesDomainFirst(sites: readonly ShowrunnerSite[]): ShowrunnerSite[] {
	const band = (site: ShowrunnerSite): number =>
		(site.addressState === 'ready' ? 0 : 2) + (site.domain.trim() ? 0 : 1);
	const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
	return [...sites].sort(
		(left, right) =>
			band(left) - band(right) ||
			compare(left.name.toLowerCase(), right.name.toLowerCase()) ||
			compare(left.siteSlug.toLowerCase(), right.siteSlug.toLowerCase())
	);
}

/** Deterministic order: name, then slug, then DID (code-point compare). */
export function sortShowrunners(rows: readonly ShowrunnerRow[]): ShowrunnerRow[] {
	const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
	return [...rows].sort(
		(left, right) =>
			compare(left.name.toLowerCase(), right.name.toLowerCase()) ||
			compare(left.slug.toLowerCase(), right.slug.toLowerCase()) ||
			compare(left.did, right.did)
	);
}

/** Case-insensitive search over name, slug and DID. */
export function filterShowrunners(
	rows: readonly ShowrunnerRow[],
	query: string
): ShowrunnerRow[] {
	const needle = query.trim().toLowerCase();
	if (!needle) return [...rows];
	return rows.filter((row) =>
		[row.name, row.slug, row.did].some((value) => value.toLowerCase().includes(needle))
	);
}

/** The served `note` plus real counts, with the coverage disclaimer. */
export function coverageSummary(
	note: string,
	coverage: CatalogCoverage,
	total: number,
	shown: number
): string {
	const addressable = coverage?.addressable ?? 0;
	const listed = coverage?.listed ?? 0;
	return (
		`${note} Showing ${shown} of ${total}. ` +
		`Coverage: addressable ${addressable}, listed ${listed}. ` +
		'This list does not establish complete coverage.'
	);
}

/** Names the catalog source in the explicit zero-row state. */
export function emptyCatalogMessage(catalogSource: string): string {
	if (catalogSource === 'gateway') return 'The RIC gateway catalog returned no Showrunner rows.';
	if (catalogSource === 'local_preview') {
		return 'The local preview catalog returned no Showrunner rows.';
	}
	return `No Showrunner rows were returned by ${catalogSource || 'the catalog'}.`;
}
