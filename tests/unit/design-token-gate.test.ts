// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
	BOOT_SPLASH_TOKENS,
	checkBootSplash,
	countHex,
	evaluateRatchet,
	parseTokenHexValues
} from '../../scripts/design-token-gate.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('design-token gate ratchet', () => {
	it('refuses a new raw hex in a previously-clean component', () => {
		const { regressions, reductions } = evaluateRatchet(
			{ 'src/lib/components/ui/Button.svelte': 1 },
			{ 'src/lib/components/ui/Button.svelte': 0 }
		);
		expect(regressions).toEqual([
			{
				file: 'src/lib/components/ui/Button.svelte',
				pin: 0,
				count: 1,
				delta: 1,
				reason: 'pin_exceeded'
			}
		]);
		expect(reductions).toEqual([]);
	});

	it('allows a decrease (paid-down debt) without a regression', () => {
		const { regressions, reductions } = evaluateRatchet(
			{ 'src/lib/components/studio/HomeDashboard.svelte': 0 },
			{ 'src/lib/components/studio/HomeDashboard.svelte': 2 }
		);
		expect(regressions).toEqual([]);
		expect(reductions).toEqual([
			{ file: 'src/lib/components/studio/HomeDashboard.svelte', pin: 2, count: 0, delta: 2 }
		]);
	});

	it('gives a new unpinned file a zero budget', () => {
		expect(evaluateRatchet({ 'src/routes/+page.svelte': 1 }, {}).regressions[0]).toMatchObject({
			pin: 0,
			reason: 'unpinned_file'
		});
		expect(evaluateRatchet({ 'src/routes/+page.svelte': 0 }, {}).regressions).toEqual([]);
	});

	it('counts every hex literal form', () => {
		expect(countHex('color: #fff; border: #FFFFFF; shadow: #12345678;')).toBe(3);
		expect(countHex('id="#studio-boot" color: rgba(0, 0, 0, 0.5)')).toBe(0);
	});
});

describe('design-token gate boot-splash exception', () => {
	const html = readFileSync(join(ROOT, 'src', 'app.html'), 'utf8');
	const tokens = parseTokenHexValues(
		readFileSync(join(ROOT, 'src', 'lib', 'styles', 'tokens.css'), 'utf8')
	);

	it('inlines exactly the six declared role values', () => {
		const result = checkBootSplash(html, tokens);
		expect(result.ok).toBe(true);
		expect(result.problems).toEqual([]);
		expect(result.allowed).toEqual([...BOOT_SPLASH_TOKENS.map((token) => tokens[token])].sort() as string[]);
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

describe('design-token gate pins', () => {
	it('scans repo-relative component and route keys at a zero ceiling', () => {
		const pins = JSON.parse(
			readFileSync(join(ROOT, 'scripts', 'design-token-pins.json'), 'utf8')
		) as { total: number; files: Record<string, number> };
		expect(pins.total).toBe(0);
		for (const file of [
			'src/lib/components/ui/Badge.svelte',
			'src/lib/components/ui/Button.svelte',
			'src/lib/components/ui/Card.svelte',
			'src/lib/components/ui/PageHeader.svelte',
			'src/lib/components/ui/StudioIcon.svelte',
			'src/routes/+layout.svelte',
			'src/routes/+page.svelte'
		]) {
			expect(pins.files[file]).toBe(0);
		}
		expect(
			Object.keys(pins.files).some((file) => file.startsWith('src/lib/components/studio/'))
		).toBe(true);
	});
});
