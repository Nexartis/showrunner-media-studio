// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
	BOOT_SPLASH_TOKENS,
	DEBT_CLASSES,
	PINNED,
	checkBootSplash,
	collectDebtFiles,
	countColorFunctions,
	countDebtLiterals,
	countHex,
	countNamedColors,
	countRawBorderRadius,
	countRawBoxShadow,
	evaluateRatchet,
	parseTokenColorValues
} from '../../scripts/design-token-gate.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('design-token literal scanner', () => {
	it('counts every hex literal form and ignores non-colour hashes', () => {
		expect(countHex('color: #fff; border: #FFFFFF; shadow: #12345678;')).toBe(3);
		expect(countHex('id="#studio-boot" color: rgba(0, 0, 0, 0.5)')).toBe(0);
	});

	it('counts rgb/rgba/hsl/hsla colour functions', () => {
		expect(
			countColorFunctions(
				'background: rgba(1, 2, 3, 0.5); color: rgb(1 2 3); border: hsl(1 2% 3%); outline: hsla(1, 2%, 3%, 0.4);'
			)
		).toBe(4);
	});

	it('counts raw border-radius values but exempts radius tokens and keywords', () => {
		const source = `
			.a { border-radius: 4px; }
			.b { border-radius: 0.55rem; }
			.c { border-radius: 50%; }
			.d { border-radius: var(--radius-md); }
			.e { border-radius: var(--radius-full, 9999px); }
			.f { border-radius: inherit; }
		`;
		expect(countRawBorderRadius(source)).toBe(3);
	});

	it('counts hardcoded box-shadow compositions but exempts shadow tokens and none', () => {
		const source = `
			.a { box-shadow: 0 1px 2px rgba(0, 0, 0, 0.5); }
			.b { box-shadow: var(--shadow-lg); }
			.c { box-shadow: none; }
		`;
		expect(countRawBoxShadow(source)).toBe(1);
	});

	it('counts named colours only inside colour-bearing declarations', () => {
		expect(countNamedColors('color: white; background: #fff;')).toBe(1);
		expect(countNamedColors("'bg-red-500/15 text-red-400'")).toBe(0);
		expect(countNamedColors('.x { white-space: nowrap; }')).toBe(0);
		expect(countNamedColors('.status-pill.green { border: 1px solid green; }')).toBe(1);
	});

	it('sums every debt class into a per-file total', () => {
		const counts = countDebtLiterals(
			'.a { color: #fff; background: rgba(0, 0, 0, 0.5); border-radius: 4px; box-shadow: 0 1px 2px red; }'
		);
		expect(counts).toEqual({
			hex: 1,
			colorFunctions: 1,
			namedColors: 1,
			rawBorderRadius: 1,
			rawBoxShadow: 1,
			total: 5
		});
	});
});

function counts(overrides: Partial<Record<(typeof DEBT_CLASSES)[number], number>> = {}) {
	const filled = Object.fromEntries(DEBT_CLASSES.map((debtClass) => [debtClass, 0])) as Record<
		(typeof DEBT_CLASSES)[number],
		number
	>;
	const merged = { ...filled, ...overrides };
	return {
		...merged,
		total: DEBT_CLASSES.reduce((sum, debtClass) => sum + merged[debtClass], 0)
	};
}

describe('design-token ratchet', () => {
	it('fails a file whose class count exceeds its pin', () => {
		const { regressions, stale } = evaluateRatchet(
			{ 'src/lib/components/ui/Button.svelte': counts({ colorFunctions: 2 }) },
			{ 'src/lib/components/ui/Button.svelte': counts({ colorFunctions: 1 }) }
		);
		expect(regressions).toEqual([
			{
				file: 'src/lib/components/ui/Button.svelte',
				debtClass: 'colorFunctions',
				pin: 1,
				count: 2,
				delta: 1,
				reason: 'pin_exceeded'
			}
		]);
		expect(stale).toEqual([]);
	});

	it('catches a class swap that keeps the file total identical', () => {
		const { regressions, stale } = evaluateRatchet(
			{ 'src/lib/components/studio/HomeDashboard.svelte': counts({ rawBorderRadius: 1 }) },
			{ 'src/lib/components/studio/HomeDashboard.svelte': counts({ hex: 1 }) }
		);
		expect(regressions).toEqual([
			{
				file: 'src/lib/components/studio/HomeDashboard.svelte',
				debtClass: 'rawBorderRadius',
				pin: 0,
				count: 1,
				delta: 1,
				reason: 'pin_exceeded'
			}
		]);
		expect(stale).toEqual([
			{
				file: 'src/lib/components/studio/HomeDashboard.svelte',
				debtClass: 'hex',
				pin: 1,
				count: 0,
				delta: 1,
				reason: 'pin_stale'
			}
		]);
	});

	it('reports pin_stale when a class pays debt down below its pin', () => {
		const { regressions, stale } = evaluateRatchet(
			{ 'src/lib/components/studio/HomeDashboard.svelte': counts() },
			{ 'src/lib/components/studio/HomeDashboard.svelte': counts({ hex: 2 }) }
		);
		expect(regressions).toEqual([]);
		expect(stale).toEqual([
			{
				file: 'src/lib/components/studio/HomeDashboard.svelte',
				debtClass: 'hex',
				pin: 2,
				count: 0,
				delta: 2,
				reason: 'pin_stale'
			}
		]);
	});

	it('fails a pinned file that no longer exists', () => {
		const { stale } = evaluateRatchet({}, { 'src/routes/+page.svelte': counts({ hex: 3 }) });
		expect(stale).toEqual([
			{
				file: 'src/routes/+page.svelte',
				debtClass: 'hex',
				pin: 3,
				count: 0,
				delta: 3,
				reason: 'pin_stale'
			}
		]);
	});

	it('gives a new unpinned file a zero budget in every class', () => {
		const regressions = evaluateRatchet(
			{ 'src/routes/+page.svelte': counts({ hex: 1 }) },
			{}
		).regressions;
		expect(regressions).toEqual([
			{
				file: 'src/routes/+page.svelte',
				debtClass: 'hex',
				pin: 0,
				count: 1,
				delta: 1,
				reason: 'unpinned_file'
			}
		]);
		expect(evaluateRatchet({ 'src/routes/+page.svelte': counts() }, {}).regressions).toEqual([]);
	});
});

describe('design-token scan scope and pins', () => {
	const current = collectDebtFiles();

	it('scans first-party global CSS and exempts the token source', () => {
		expect(current['src/app.css'].total).toBeGreaterThan(0);
		expect(current['src/lib/styles/tokens.css']).toBeUndefined();
	});

	it('keeps the embedded PINNED map equal to the live per-class baseline', () => {
		expect(PINNED).toEqual(current);
	});

	it('pins every scanned file in every debt class, including clean surfaces', () => {
		const pinned = PINNED as Record<string, Record<string, number>>;
		for (const file of Object.keys(current)) {
			expect(pinned[file]).toBeTypeOf('object');
			for (const debtClass of DEBT_CLASSES) {
				expect(pinned[file][debtClass]).toBeTypeOf('number');
			}
		}
		for (const file of [
			'src/lib/components/ui/Badge.svelte',
			'src/lib/components/ui/Button.svelte',
			'src/lib/components/ui/Card.svelte',
			'src/lib/components/ui/PageHeader.svelte',
			'src/lib/components/ui/StudioIcon.svelte',
			'src/routes/+layout.svelte',
			'src/routes/+page.svelte'
		]) {
			expect(pinned[file].total).toBe(0);
		}
	});
});

describe('design-token boot-splash exception', () => {
	const html = readFileSync(join(ROOT, 'src', 'app.html'), 'utf8');
	const tokens = parseTokenColorValues(
		readFileSync(join(ROOT, 'src', 'lib', 'styles', 'tokens.css'), 'utf8')
	);

	it('inlines exactly the declared role values, colour functions included', () => {
		const result = checkBootSplash(html, tokens);
		expect(result.ok).toBe(true);
		expect(result.problems).toEqual([]);
		expect(result.allowed).toEqual(
			[...BOOT_SPLASH_TOKENS.map((token) => tokens[token])].sort() as string[]
		);
	});

	it('fails when the splash alpha drifts from the accent-soft token', () => {
		const drifted = html.replace('rgba(56, 189, 248, 0.15)', 'rgba(56, 189, 248, 0.16)');
		const result = checkBootSplash(drifted, tokens);
		expect(result.ok).toBe(false);
		expect(result.problems).toContainEqual({
			kind: 'foreign_color',
			value: 'rgba(56,189,248,0.16)'
		});
		expect(result.problems).toContainEqual({
			kind: 'token_value_absent',
			token: '--color-accent-interactive-soft'
		});
	});

	it('detects drift when the splash adds a foreign hex', () => {
		const drifted = `${html}\n<style>.drift { color: #a78bfa; }</style>`;
		const result = checkBootSplash(drifted, tokens);
		expect(result.ok).toBe(false);
		expect(result.problems).toContainEqual({ kind: 'foreign_hex', value: '#a78bfa' });
	});

	it('detects drift when a token value moves but the splash does not', () => {
		const moved = { ...tokens, '--color-brand-accent': '#ff0000' };
		const result = checkBootSplash(html, moved);
		expect(result.ok).toBe(false);
		expect(result.problems).toContainEqual({
			kind: 'token_value_absent',
			token: '--color-brand-accent'
		});
	});
});
