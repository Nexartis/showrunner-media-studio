// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Pure copy + decision helpers for the environment surface.
 *
 * Every operator-visible string the badge, switcher, sign-in panel and picker
 * render lives here so the copy can be asserted without a browser and the
 * components stay presentation-only. No raw colours or radii are defined here.
 */
import type {
	CatalogCoverage,
	DeploymentStudioEnv,
	SelectedStudioEnv,
	ShowrunnerProvenance,
	ShowrunnerRow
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

export const SWITCHER_COPY = {
	title: 'Switch environment',
	boundary:
		'Your session and Showrunner selection will be cleared; local projects stay on this machine.',
	confirm: 'Switch environment',
	cancel: 'Cancel',
	typedConfirmation: 'Type prod to confirm',
	typedHint: 'Dev → Prod clears this session and switches to the production plane.',
	pinned: 'This feature deployment is pinned to the dev remote plane.',
	targetLabel: 'Target plane',
	originLabel: 'Studio origin'
} as const;

const PROBE_CLASS_COPY: Record<string, string> = {
	probe_error: 'Showrunner did not respond',
	showrunner_binding_unavailable: 'Showrunner has no binding endpoint',
	binding_authentication_required: 'the sign-in was rejected',
	probe_forbidden: 'the Showrunner refused the check',
	showrunner_binding_contract_mismatch: 'the Showrunner returned an unexpected response',
	probe_rate_limited: 'the Showrunner rate-limited the check'
};

/** Human sentence for a probe failure class. Never collapses to "Not a member". */
export function probeClassCopy(probeClass: string): string {
	return PROBE_CLASS_COPY[probeClass] ?? 'the check failed';
}

export interface ProvenanceChip {
	label: string;
	tone: 'ok' | 'warn' | 'danger' | 'muted';
	selectable: boolean;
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
 * The exact provenance chip for a row.
 *
 * A bound row whose probe failed is `listed` with a `probeClass`; it renders as
 * "Couldn't check — …" (warn) and is never selectable. Only `member` and
 * `owner` can be selected; `owner` is never rendered as "Member".
 */
export function provenanceChip(
	row: Pick<ShowrunnerRow, 'provenance' | 'probeClass'>,
	checkedAt: string | undefined
): ProvenanceChip {
	const provenance: ShowrunnerProvenance = row.provenance;
	if (provenance === 'member') {
		return {
			label: `Member · checked ${formatCheckedAt(checkedAt)}`,
			tone: 'ok',
			selectable: true
		};
	}
	if (provenance === 'owner') {
		return { label: 'Site owner', tone: 'ok', selectable: true };
	}
	if (provenance === 'none') {
		return { label: 'Not a member', tone: 'danger', selectable: false };
	}
	if (provenance === 'listed' && row.probeClass) {
		return {
			label: `Couldn't check — ${probeClassCopy(row.probeClass)}. (${row.probeClass})`,
			tone: 'warn',
			selectable: false
		};
	}
	if (provenance === 'listed') {
		return { label: 'Not checked', tone: 'muted', selectable: false };
	}
	return { label: 'Not reachable from this studio', tone: 'muted', selectable: false };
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
	return (
		`${note} Showing ${shown} of ${total}. ` +
		`Coverage: bound ${coverage.bound}, reachable ${coverage.reachable}, member ${coverage.member}, ` +
		`owner ${coverage.owner}, not a member ${coverage.none}, not checked ${coverage.listed}, ` +
		`unreachable ${coverage.unreachable}. This list does not establish complete coverage.`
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
