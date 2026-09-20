// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	FONT_FAMILIES,
	FONT_WEIGHTS,
	PACKAGED_FONT_STYLE_COUNT,
	containsThaiGlyphs,
	fontCssFamily,
	fontFileName,
	fontNameMatches,
	fontStyleId,
	readSfntFamilyNames
} from '../../src/lib/finishing';

describe('font-catalog and font-table', () => {
	it('defines 12 font families and 48 packaged styles', () => {
		expect(FONT_FAMILIES).toHaveLength(12);
		expect(FONT_WEIGHTS).toHaveLength(2);
		expect(PACKAGED_FONT_STYLE_COUNT).toBe(48);
	});

	it('generates consistent font style ids and file names', () => {
		const style = { fontFamily: 'inter' as const, fontWeight: 700 as const, italic: false };
		expect(fontStyleId(style)).toBe('inter-700-normal');
		expect(fontFileName(style)).toBe('inter-700-normal.ttf');

		const italicStyle = { fontFamily: 'roboto' as const, fontWeight: 400 as const, italic: true };
		expect(fontStyleId(italicStyle)).toBe('roboto-400-italic');
		expect(fontFileName(italicStyle)).toBe('roboto-400-italic.ttf');
	});

	it('generates css font family with BL prefix and thai fallback', () => {
		expect(fontCssFamily('inter')).toBe("'BL Inter', 'BL Noto Sans Thai', sans-serif");
		expect(fontCssFamily('Roboto')).toBe("'BL Roboto', 'BL Noto Sans Thai', sans-serif");
		expect(fontCssFamily('montserrat')).toBe("'BL Montserrat', 'BL Noto Sans Thai', sans-serif");
	});

	it('detects thai glyphs in multilingual text', () => {
		expect(containsThaiGlyphs('Hello World')).toBe(false);
		expect(containsThaiGlyphs('สวัสดี')).toBe(true);
		expect(containsThaiGlyphs('AIMVS กรุงเทพฯ')).toBe(true);
	});

	it('reads TrueType name table from real font file accurately', () => {
		const fontPath = resolve(process.cwd(), 'static/fonts/inter-400-normal.ttf');
		const bytes = new Uint8Array(readFileSync(fontPath));
		const names = readSfntFamilyNames(bytes);

		expect(names.family).toBe('Inter');
		expect(names.fullName).toBe('Inter Regular');
		expect(fontNameMatches('Inter', names)).toBe(true);
		expect(fontNameMatches('BL Inter', names)).toBe(true);
		expect(fontNameMatches('Roboto', names)).toBe(false);
	});
});
