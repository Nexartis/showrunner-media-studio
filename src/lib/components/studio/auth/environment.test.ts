// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	coverageSummary,
	emptyCatalogMessage,
	envBadgeAriaLabel,
	envBadgeLabel,
	failureChip,
	filterShowrunners,
	formatCheckedAt,
	hasSiteStep,
	isMembershipDenial,
	membershipChip,
	PICKER_COPY,
	probeClassCopy,
	provenanceChip,
	readySites,
	siteLabelFor,
	siteToken,
	sortShowrunners,
	sortSitesDomainFirst,
	SIGN_IN_COPY,
	SWITCHER_COPY
} from './environment';
import type { ShowrunnerRow, ShowrunnerSite } from './types';

const site = (overrides: Partial<ShowrunnerSite>): ShowrunnerSite => ({
	siteDid: 'did:webvh:registry:showrunner:gold-hour:site:main',
	siteSlug: 'main',
	name: 'Main Site',
	domain: 'gold-hour.showrunner.link',
	siteOrigin: 'https://gold-hour.showrunner.link',
	addressState: 'ready',
	...overrides
});

const row = (overrides: Partial<ShowrunnerRow>): ShowrunnerRow => ({
	did: 'did:webvh:showrunner:gold-hour',
	slug: 'gold-hour',
	name: 'Gold Hour',
	description: '',
	logoUrl: null,
	sites: [],
	addressable: false,
	provenance: 'listed',
	...overrides
});

describe('environment badge', () => {
	it('renders DEV / PROD / LOCAL and names the plane plus sign-in state', () => {
		expect(envBadgeLabel('local')).toBe('LOCAL');
		expect(envBadgeLabel('dev')).toBe('DEV');
		expect(envBadgeLabel('prod')).toBe('PROD');

		expect(
			envBadgeAriaLabel({ studioEnv: 'dev', deploymentEnv: 'dev', authenticated: true })
		).toBe('Development · signed in');
		expect(
			envBadgeAriaLabel({ studioEnv: 'prod', deploymentEnv: 'prod', authenticated: false })
		).toBe('Production · signed out');
		expect(
			envBadgeAriaLabel({ studioEnv: 'local', deploymentEnv: 'local', authenticated: true })
		).toBe('Local workspace · signed in');
		expect(
			envBadgeAriaLabel({ studioEnv: 'dev', deploymentEnv: 'feature', authenticated: false })
		).toBe('Development (feature deployment, dev plane) · signed out');
	});
});

describe('sign-in and environment-switch copy', () => {
	it('carries the exact sign-in copy', () => {
		expect(SIGN_IN_COPY.title).toBe('Sign in for Showrunner');
		expect(SIGN_IN_COPY.body('DEV')).toBe(
			'Local projects stay available. Signing in adds the DEV Showrunner catalog, live reads, and team writes.'
		);
		expect(SIGN_IN_COPY.emailLabel).toBe('Work email');
		expect(SIGN_IN_COPY.primary).toBe('Email me a sign-in link');
	});

	it('lists what the switch clears and keeps, and names the target catalog', () => {
		expect(SWITCHER_COPY.title).toBe('Switch environment');
		expect(SWITCHER_COPY.cleared).toEqual(['session', 'Showrunner selection', 'site']);
		expect(SWITCHER_COPY.kept).toEqual(['local projects on this machine']);
		expect(SWITCHER_COPY.targetCatalog).toBe(
			'The target plane has its own Showrunner catalog.'
		);
		expect(SWITCHER_COPY.boundary).toBe(
			'Cleared: session, Showrunner selection and site. Kept: local projects on this machine. The target plane has its own Showrunner catalog.'
		);
		expect(SWITCHER_COPY.typedConfirmation).toBe('Type prod to confirm');
	});
});

describe('list-render provenance chips', () => {
	it('renders exactly two list values and never probes', () => {
		expect(
			provenanceChip({ provenance: 'selectable', addressable: true })
		).toEqual({
			label: 'Membership not checked',
			tone: 'muted',
			selectable: true
		});
		expect(provenanceChip({ provenance: 'listed', addressable: false })).toEqual({
			label: 'No public address',
			tone: 'warn',
			selectable: false
		});
		// A selectable row without addresses is never selectable.
		expect(provenanceChip({ provenance: 'selectable', addressable: false })).toMatchObject({
			label: 'No public address',
			selectable: false
		});
	});

	it('carries the domainless reason and never offers a retry on that row', () => {
		expect(PICKER_COPY.noAddressReason).toBe(
			'This Showrunner has no active site with a public address, so Studio cannot operate it. Its owner must add a custom domain in the Registry.'
		);
	});
});

describe('membership chips after a probe', () => {
	const base = {
		membershipStatus: 'active' as const,
		ownerFallback: false,
		role: 'member',
		resolvedAt: '2026-11-14T23:46:00.000Z'
	};

	it('renders member, owner and non-member exactly', () => {
		expect(membershipChip(base)).toEqual({
			label: 'Member · checked 23:46 UTC',
			tone: 'ok',
			selectable: true
		});
		expect(membershipChip({ ...base, ownerFallback: true, role: 'owner' })).toEqual({
			label: 'Site owner',
			tone: 'ok',
			selectable: true
		});
		expect(membershipChip({ ...base, membershipStatus: 'none', role: null })).toEqual({
			label: 'Not a member',
			tone: 'danger',
			selectable: false
		});
	});

	it('keeps the raw class in the title and out of the visible failure label', () => {
		const chip = failureChip('probe_error');
		expect(chip.label).toBe("Couldn't check — Showrunner did not respond");
		expect(chip.rawClass).toBe('probe_error');
		expect(chip.label).not.toContain('probe_error');
		expect(chip.selectable).toBe(false);
		expect(probeClassCopy('showrunner_binding_unavailable')).toBe(
			'Showrunner has no binding endpoint'
		);
		expect(probeClassCopy('site_address_missing')).toBe('the site has no public address');
		expect(probeClassCopy('not_a_known_class')).toBe('the check failed');
	});

	it('treats membership_denied as a definitive answer, not a check failure', () => {
		expect(isMembershipDenial('membership_denied')).toBe(true);
		expect(isMembershipDenial('probe_error')).toBe(false);
		expect(failureChip('membership_denied').label).toBe("Couldn't check — no membership");
	});

	it('formats a strict timestamp in UTC and never invents one', () => {
		expect(formatCheckedAt('2026-11-14T07:05:00.000Z')).toBe('07:05 UTC');
		expect(formatCheckedAt(undefined)).toBe('unknown time');
		expect(formatCheckedAt('not-a-date')).toBe('unknown time');
	});
});

describe('sites and the site step', () => {
	it('derives siteLabel as unique name, else slug, else domain', () => {
		const sites = [
			site({ siteSlug: 'main', name: 'Main', domain: 'main.showrunner.link' }),
			site({ siteSlug: 'rehearsal', name: 'Rehearsal', domain: 'rehearsal.showrunner.link' })
		];
		expect(siteLabelFor({ sites }, sites[0])).toBe('Main');
		const duplicated = [
			site({ siteSlug: 'alpha', name: 'Shared', domain: 'alpha.link' }),
			site({ siteSlug: 'beta', name: 'Shared', domain: 'beta.link' })
		];
		expect(siteLabelFor({ sites: duplicated }, duplicated[1])).toBe('beta');
		expect(siteLabelFor({ sites }, site({ siteSlug: '', name: '', domain: 'only.link' }))).toBe(
			'only.link'
		);
	});

	it('renders the compact site token', () => {
		expect(siteToken({ sites: [site({})] })).toBe('1 site · gold-hour.showrunner.link');
		expect(siteToken({ sites: [site({}), site({ siteSlug: 'two' })] })).toBe('2 sites');
		expect(siteToken({ sites: [] })).toBe('No active site');
		expect(siteToken({ sites: [site({ domain: '' })] })).toBe('1 site · no public address');
	});

	it('uses the site step only when more than one ready site exists', () => {
		expect(hasSiteStep({ sites: [site({})] })).toBe(false);
		expect(hasSiteStep({ sites: [site({}), site({ siteSlug: 'two' })] })).toBe(true);
		expect(
			hasSiteStep({
				sites: [site({}), site({ siteSlug: 'two', addressState: 'missing', domain: '' })]
			})
		).toBe(false);
		expect(readySites({ sites: [site({}), site({ siteSlug: 'two', addressState: 'invalid' })] })).toHaveLength(
			1
		);
	});

	it('orders sites domain-first', () => {
		const ordered = sortSitesDomainFirst([
			site({ siteSlug: 'missing', name: 'Zulu', domain: '', addressState: 'missing' }),
			site({ siteSlug: 'ready-no-domain', name: 'Alpha', domain: '' }),
			site({ siteSlug: 'ready-domain', name: 'Bravo', domain: 'bravo.showrunner.link' })
		]);
		expect(ordered.map((entry) => entry.siteSlug)).toEqual([
			'ready-domain',
			'ready-no-domain',
			'missing'
		]);
	});
});

describe('catalog ordering, search and coverage', () => {
	const rows: ShowrunnerRow[] = [
		row({ did: 'did:webvh:showrunner:zeta', slug: 'zeta', name: 'Zeta', provenance: 'listed' }),
		row({
			did: 'did:webvh:showrunner:alpha',
			slug: 'alpha',
			name: 'alpha',
			sites: [site({})],
			addressable: true,
			provenance: 'selectable'
		}),
		row({ did: 'did:webvh:showrunner:beta', slug: 'beta', name: 'Beta', provenance: 'listed' })
	];

	it('sorts deterministically by name, then slug, then DID', () => {
		expect(sortShowrunners(rows).map((entry) => entry.slug)).toEqual(['alpha', 'beta', 'zeta']);
		const hundred = Array.from({ length: 100 }, (_, index) =>
			row({
				did: `did:webvh:showrunner:${String(index).padStart(3, '0')}`,
				slug: `slug-${String(index).padStart(3, '0')}`,
				name: `Name ${String(99 - index).padStart(3, '0')}`
			})
		);
		const first = sortShowrunners(hundred).map((entry) => entry.did);
		const second = sortShowrunners([...hundred].reverse()).map((entry) => entry.did);
		expect(first).toEqual(second);
		expect(first[0]).toBe('did:webvh:showrunner:099');
	});

	it('searches name, slug and DID case-insensitively', () => {
		expect(filterShowrunners(rows, 'ZETA').map((entry) => entry.slug)).toEqual(['zeta']);
		expect(filterShowrunners(rows, 'alpha').map((entry) => entry.slug)).toEqual(['alpha']);
		expect(filterShowrunners(rows, 'showrunner:beta')).toHaveLength(1);
		expect(filterShowrunners(rows, '   ')).toHaveLength(3);
	});

	it('uses the served note plus addressable/listed counts and disclaims coverage', () => {
		const summary = coverageSummary(
			'The directory is active-only.',
			{ total: 7, addressable: 3, listed: 4 },
			7,
			5
		);
		expect(summary).toContain('The directory is active-only.');
		expect(summary).toContain('Showing 5 of 7.');
		expect(summary).toContain('addressable 3');
		expect(summary).toContain('listed 4');
		expect(summary).toContain('This list does not establish complete coverage.');
	});

	it('names the catalog source in the empty state', () => {
		expect(emptyCatalogMessage('gateway')).toBe(
			'The RIC gateway catalog returned no Showrunner rows.'
		);
		expect(emptyCatalogMessage('local_preview')).toBe(
			'The local preview catalog returned no Showrunner rows.'
		);
	});
});

describe('design tokens', () => {
	const dir = new URL('./', import.meta.url);
	const components = [
		'EnvironmentBadge.svelte',
		'EnvironmentSwitcher.svelte',
		'SignInPanel.svelte',
		'ShowrunnerBadge.svelte',
		'ShowrunnerPicker.svelte'
	];

	function tokensCss(): string {
		return readFileSync(
			fileURLToPath(new URL('../../../styles/tokens.css', import.meta.url)),
			'utf8'
		);
	}

	function channel(value: number): number {
		const srgb = value / 255;
		return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	}

	function luminance(hex: string): number {
		const clean = hex.replace('#', '');
		const full =
			clean.length === 3
				? clean
						.split('')
						.map((part) => `${part}${part}`)
						.join('')
				: clean;
		const r = Number.parseInt(full.slice(0, 2), 16);
		const g = Number.parseInt(full.slice(2, 4), 16);
		const b = Number.parseInt(full.slice(4, 6), 16);
		return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
	}

	function contrast(a: string, b: string): number {
		const light = Math.max(luminance(a), luminance(b));
		const dark = Math.min(luminance(a), luminance(b));
		return (light + 0.05) / (dark + 0.05);
	}

	it('declares an AA PROD environment token and a modal scrim', () => {
		const css = tokensCss();
		expect(css).toMatch(/--color-env-prod:\s*#fdba74;/u);
		expect(css).toMatch(/--color-env-prod-soft:\s*rgba\(251, 146, 60, 0\.16\);/u);
		expect(css).toMatch(/--color-env-prod-border:\s*rgba\(251, 146, 60, 0\.45\);/u);
		expect(css).toMatch(/--color-surface-scrim:\s*rgba\(9, 9, 11, 0\.72\);/u);

		const bg = css.match(/--color-surface-bg:\s*(#[0-9a-f]{6})/iu)?.[1] ?? '#09090b';
		expect(contrast('#fdba74', bg)).toBeGreaterThanOrEqual(4.5);

		const softOver = (channelValue: number, base: number): number =>
			Math.round(0.16 * channelValue + 0.84 * base);
		const blended = `#${[softOver(251, 9), softOver(146, 9), softOver(60, 11)]
			.map((value) => value.toString(16).padStart(2, '0'))
			.join('')}`;
		expect(contrast('#fdba74', blended)).toBeGreaterThanOrEqual(4.5);
	});

	it('keeps every auth component token-only (no raw colour, radius or shadow)', () => {
		for (const file of components) {
			const source = readFileSync(new URL(file, dir), 'utf8');
			expect(source, `${file} must not contain a raw hex colour`).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
			expect(source, `${file} must not contain a colour function`).not.toMatch(
				/\b(?:rgb|rgba|hsl|hsla)\(/iu
			);
			expect(source, `${file} must not hardcode a radius`).not.toMatch(
				/border-radius:(?!\s*var\()[^;]+;/iu
			);
			for (const line of source.split('\n')) {
				if (!line.includes('box-shadow:')) continue;
				expect(line, `${file} box-shadow must use a token`).toContain('var(--shadow-');
			}
		}
	});
});
