// SPDX-License-Identifier: MIT
import type { ResolvedTextStyle, TextFontFamily, TextFontWeight } from './contracts.ts';

export interface FontFamilyOption {
	id: TextFontFamily;
	label: string;
	category: 'sans-serif' | 'serif';
}

/**
 * Portable fallback for Thai metadata. It is deliberately not another
 * editor style: the visible catalog stays at the requested 48 choices while
 * exports and previews can still render multilingual Showrunner titles.
 */
export const THAI_FALLBACK_FONT_STYLE_ID = 'unicode-thai-fallback';
export const THAI_FALLBACK_FONT_FILE = 'noto-sans-thai-variable.ttf';

export function containsThaiGlyphs(value: string): boolean {
	return /[\u0e00-\u0e7f]/u.test(value);
}

export const FONT_FAMILIES: ReadonlyArray<FontFamilyOption> = [
	{ id: 'roboto', label: 'Roboto', category: 'sans-serif' },
	{ id: 'open-sans', label: 'Open Sans', category: 'sans-serif' },
	{ id: 'lato', label: 'Lato', category: 'sans-serif' },
	{ id: 'montserrat', label: 'Montserrat', category: 'sans-serif' },
	{ id: 'poppins', label: 'Poppins', category: 'sans-serif' },
	{ id: 'inter', label: 'Inter', category: 'sans-serif' },
	{ id: 'noto-sans', label: 'Noto Sans', category: 'sans-serif' },
	{ id: 'raleway', label: 'Raleway', category: 'sans-serif' },
	{ id: 'source-sans-3', label: 'Source Sans 3', category: 'sans-serif' },
	{ id: 'nunito-sans', label: 'Nunito Sans', category: 'sans-serif' },
	{ id: 'ibm-plex-sans', label: 'IBM Plex Sans', category: 'sans-serif' },
	{ id: 'merriweather', label: 'Merriweather', category: 'serif' }
];

export const FONT_WEIGHTS: ReadonlyArray<{ value: TextFontWeight; label: string }> = [
	{ value: 400, label: 'Regular' },
	{ value: 700, label: 'Bold' }
];

export function fontStyleId(
	style: Pick<ResolvedTextStyle, 'fontFamily' | 'fontWeight' | 'italic'>
): string {
	return `${style.fontFamily}-${style.fontWeight}-${style.italic ? 'italic' : 'normal'}`;
}

export function fontFileName(
	style: Pick<ResolvedTextStyle, 'fontFamily' | 'fontWeight' | 'italic'>
): string {
	return `${fontStyleId(style)}.ttf`;
}

export function fontCssFamily(fontFamily: TextFontFamily | string): string {
	const matched = FONT_FAMILIES.find(
		(font) => font.id === fontFamily || font.label.toLowerCase() === String(fontFamily).toLowerCase()
	);
	return `'BL ${matched?.label ?? 'Inter'}', 'BL Noto Sans Thai', sans-serif`;
}

/** 12 families × regular/bold × roman/italic = 48 packaged text styles. */
export const PACKAGED_FONT_STYLE_COUNT = FONT_FAMILIES.length * FONT_WEIGHTS.length * 2;
