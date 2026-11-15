// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	coverageSummary,
	emptyCatalogMessage,
	envBadgeAriaLabel,
	envBadgeLabel,
	filterShowrunners,
	formatCheckedAt,
	provenanceChip,
	probeClassCopy,
	sortShowrunners,
	SIGN_IN_COPY,
	SWITCHER_COPY
} from './environment';
import type { ShowrunnerRow } from './types';

const row = (overrides: Partial<ShowrunnerRow>): ShowrunnerRow => ({
	did: 'did:webvh:showrunner:gold-hour',
	slug: 'gold-hour',
	name: 'Gold Hour',
	description: '',
	logoUrl: null,
	provenance: 'unreachable',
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

	it('carries the exact sign-in copy', () => {
		expect(SIGN_IN_COPY.title).toBe('Sign in for Showrunner');
		expect(SIGN_IN_COPY.body('DEV')).toBe(
			'Local projects stay available. Signing in adds the DEV Showrunner catalog, live reads, and team writes.'
		);
		expect(SIGN_IN_COPY.emailLabel).toBe('Work email');
		expect(SIGN_IN_COPY.primary).toBe('Email me a sign-in link');
	});

	it('carries the exact switcher boundary copy', () => {
		expect(SWITCHER_COPY.title).toBe('Switch environment');
		expect(SWITCHER_COPY.boundary).toBe(
			'Your session and Showrunner selection will be cleared; local projects stay on this machine.'
		);
		expect(SWITCHER_COPY.typedConfirmation).toBe('Type prod to confirm');
	});
});

describe('provenance chips', () => {
	it('renders the five exact values and never upgrades an owner', () => {
		expect(provenanceChip(row({ provenance: 'unreachable' }), undefined)).toEqual({
			label: 'Not reachable from this studio',
			tone: 'muted',
			selectable: false
		});
		expect(provenanceChip(row({ provenance: 'listed' }), undefined)).toEqual({
			label: 'Not checked',
			tone: 'muted',
			selectable: false
		});
		expect(provenanceChip(row({ provenance: 'none' }), undefined)).toEqual({
			label: 'Not a member',
			tone: 'danger',
			selectable: false
		});
		expect(provenanceChip(row({ provenance: 'owner' }), undefined)).toEqual({
			label: 'Site owner',
			tone: 'ok',
			selectable: true
		});
		const member = provenanceChip(row({ provenance: 'member' }), '2026-11-14T23:46:00.000Z');
		expect(member.label).toBe('Member · checked 23:46 UTC');
		expect(member.selectable).toBe(true);
	});

	it('renders a probe failure as its class, never as "Not a member"', () => {
		const chip = provenanceChip(
			row({ provenance: 'listed', probeClass: 'probe_error' }),
			undefined
		);
		expect(chip.label).toBe(
			"Couldn't check — Showrunner did not respond. (probe_error)"
		);
		expect(chip.selectable).toBe(false);
		expect(chip.label).not.toBe('Not a member');
		expect(probeClassCopy('showrunner_binding_unavailable')).toBe(
			'Showrunner has no binding endpoint'
		);
		expect(probeClassCopy('not_a_known_class')).toBe('the check failed');
	});

	it('formats a strict timestamp in UTC and never invents one', () => {
		expect(formatCheckedAt('2026-11-14T07:05:00.000Z')).toBe('07:05 UTC');
		expect(formatCheckedAt(undefined)).toBe('unknown time');
		expect(formatCheckedAt('not-a-date')).toBe('unknown time');
	});
});

describe('catalog ordering, search and coverage', () => {
	const rows: ShowrunnerRow[] = [
		row({ did: 'did:webvh:showrunner:zeta', slug: 'zeta', name: 'Zeta', provenance: 'listed' }),
		row({ did: 'did:webvh:showrunner:alpha', slug: 'alpha', name: 'alpha', provenance: 'member' }),
		row({ did: 'did:webvh:showrunner:beta', slug: 'beta', name: 'Beta', provenance: 'none' })
	];

	it('sorts deterministically by name, then slug, then DID', () => {
		expect(sortShowrunners(rows).map((entry) => entry.slug)).toEqual([
			'alpha',
			'beta',
			'zeta'
		]);
		// Sorting is total and repeatable for 100 rows.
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

	it('uses the served note plus counts and disclaims complete coverage', () => {
		const summary = coverageSummary(
			'Membership is verified live only for the bound Showrunner.',
			{
				total: 3,
				bound: 1,
				reachable: 1,
				member: 1,
				none: 0,
				owner: 0,
				listed: 0,
				unreachable: 2
			},
			3,
			2
		);
		expect(summary).toContain('Membership is verified live only for the bound Showrunner.');
		expect(summary).toContain('Showing 2 of 3.');
		expect(summary).toContain('bound 1');
		expect(summary).toContain('unreachable 2');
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

		// The soft wash over the app canvas, as rendered behind the PROD text.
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
