// SPDX-License-Identifier: MIT
import type { AttributionStylePreset, TextFontFamily, TextFontWeight } from './contracts.ts';
import type { MediaCompilationTransitionType } from '../media/compilation.ts';
import { safeAreaGuide, type SafeAreaGuide } from './safe-areas.ts';

export type ChannelCode =
	| 'CH 01'
	| 'CH 02'
	| 'CH 03'
	| 'CH 04'
	| 'CH 05'
	| 'CH 06'
	| 'CH 07'
	| 'CH 08'
	| 'CH 09'
	| 'CH 10';

export type ChannelLowerThirdVariant =
	| 'neon-rail'
	| 'kinetic-strip'
	| 'botanical-card'
	| 'studio-glass'
	| 'archival-plaque'
	| 'desert-slate'
	| 'telemetry-bar'
	| 'coastal-ribbon'
	| 'showcase-badge'
	| 'cinema-ledger';

export interface ChannelBrandPalette {
	canvas: string;
	panel: string;
	primary: string;
	secondary: string;
	ink: string;
}

export interface ChannelBrandTypography {
	headlineFont: TextFontFamily;
	bodyFont: TextFontFamily;
	headlineWeight: TextFontWeight;
	bodyWeight: TextFontWeight;
	headlineSizePx: number;
	bodySizePx: number;
}

export interface ChannelBugLabelSpec {
	text: string;
	anchor: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
	insetNormalized: { x: number; y: number };
	opacity: number;
}

export interface ChannelStingSpec {
	durationSeconds: number;
	transitionType: MediaCompilationTransitionType;
	audioTag: string;
	introHoldSeconds: number;
	outroFadeSeconds: number;
}

export interface ChannelLowerThirdGeometry {
	anchor: 'bottom-left' | 'bottom-right';
	stylePreset: AttributionStylePreset;
	x: number;
	y: number;
	maxWidth: number;
	maxHeight: number;
}

export interface ChannelBrandPreset {
	channelCode: ChannelCode;
	channelNumber: number;
	slug: string;
	name: string;
	palette: ChannelBrandPalette;
	typography: ChannelBrandTypography;
	bugLabel: ChannelBugLabelSpec;
	lowerThirdVariant: ChannelLowerThirdVariant;
	lowerThirdGeometry: ChannelLowerThirdGeometry;
	stingSpec: ChannelStingSpec;
	safeArea: SafeAreaGuide;
}

const BROADCAST_SAFE_AREA = safeAreaGuide('broadcast');

function makeLowerThirdGeometry(
	stylePreset: AttributionStylePreset,
	anchor: 'bottom-left' | 'bottom-right' = 'bottom-left'
): ChannelLowerThirdGeometry {
	const { x, y, width, height } = BROADCAST_SAFE_AREA.box;
	const maxWidth = Number((width * 0.72).toFixed(4));
	const maxHeight = Number((height * 0.24).toFixed(4));
	const posX =
		anchor === 'bottom-left' ? x : Number((x + width - maxWidth).toFixed(4));
	const posY = Number((y + height - maxHeight).toFixed(4));
	return {
		anchor,
		stylePreset,
		x: posX,
		y: posY,
		maxWidth,
		maxHeight
	};
}

function makeBugInset(): { x: number; y: number } {
	return {
		x: BROADCAST_SAFE_AREA.box.x,
		y: BROADCAST_SAFE_AREA.box.y
	};
}

export const CHANNEL_BRAND_PRESETS: readonly ChannelBrandPreset[] = [
	{
		channelCode: 'CH 01',
		channelNumber: 1,
		slug: 'mvc',
		name: 'The AI Music and Video Channel',
		palette: {
			canvas: '#090d16',
			panel: '#0f172a',
			primary: '#38bdf8',
			secondary: '#f472b6',
			ink: '#f8fafc'
		},
		typography: {
			headlineFont: 'poppins',
			bodyFont: 'inter',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 44,
			bodySizePx: 26
		},
		bugLabel: {
			text: 'CH 01 · MVC',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.92
		},
		lowerThirdVariant: 'neon-rail',
		lowerThirdGeometry: makeLowerThirdGeometry('black-panel', 'bottom-left'),
		stingSpec: {
			durationSeconds: 3.5,
			transitionType: 'circlecrop',
			audioTag: 'mvc-synth-chime-v1',
			introHoldSeconds: 1.5,
			outroFadeSeconds: 0.5
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 02',
		channelNumber: 2,
		slug: 'action-dirt-surf-snow',
		name: 'Action! Dirt, Surf, Snow',
		palette: {
			canvas: '#0b131e',
			panel: '#111827',
			primary: '#f97316',
			secondary: '#06b6d4',
			ink: '#ffffff'
		},
		typography: {
			headlineFont: 'montserrat',
			bodyFont: 'roboto',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 44,
			bodySizePx: 26
		},
		bugLabel: {
			text: 'CH 02 · ACTION!',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.92
		},
		lowerThirdVariant: 'kinetic-strip',
		lowerThirdGeometry: makeLowerThirdGeometry('black-panel', 'bottom-left'),
		stingSpec: {
			durationSeconds: 3.0,
			transitionType: 'wipeleft',
			audioTag: 'action-percussion-hit-v1',
			introHoldSeconds: 1.2,
			outroFadeSeconds: 0.4
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 03',
		channelNumber: 3,
		slug: 'livewell-channel',
		name: 'The Live Well Channel',
		palette: {
			canvas: '#0d1b18',
			panel: '#132a24',
			primary: '#34d399',
			secondary: '#fde68a',
			ink: '#ecfdf5'
		},
		typography: {
			headlineFont: 'nunito-sans',
			bodyFont: 'open-sans',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 42,
			bodySizePx: 25
		},
		bugLabel: {
			text: 'CH 03 · LIVE WELL',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.9
		},
		lowerThirdVariant: 'botanical-card',
		lowerThirdGeometry: makeLowerThirdGeometry('lower-edge', 'bottom-left'),
		stingSpec: {
			durationSeconds: 4.0,
			transitionType: 'dissolve',
			audioTag: 'livewell-warm-pad-v1',
			introHoldSeconds: 1.8,
			outroFadeSeconds: 0.6
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 04',
		channelNumber: 4,
		slug: 'the-sound-room',
		name: 'The Sound Room',
		palette: {
			canvas: '#12101a',
			panel: '#1e1b2e',
			primary: '#a78bfa',
			secondary: '#fbbf24',
			ink: '#f5f3ff'
		},
		typography: {
			headlineFont: 'raleway',
			bodyFont: 'source-sans-3',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 42,
			bodySizePx: 25
		},
		bugLabel: {
			text: 'CH 04 · SOUND ROOM',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.9
		},
		lowerThirdVariant: 'studio-glass',
		lowerThirdGeometry: makeLowerThirdGeometry('black-panel', 'bottom-left'),
		stingSpec: {
			durationSeconds: 3.5,
			transitionType: 'fade',
			audioTag: 'soundroom-analog-chord-v1',
			introHoldSeconds: 1.5,
			outroFadeSeconds: 0.5
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 05',
		channelNumber: 5,
		slug: 'the-deep-archive',
		name: 'The Deep Archive',
		palette: {
			canvas: '#0b0e14',
			panel: '#161b26',
			primary: '#e2b714',
			secondary: '#94a3b8',
			ink: '#f8fafc'
		},
		typography: {
			headlineFont: 'merriweather',
			bodyFont: 'ibm-plex-sans',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 40,
			bodySizePx: 24
		},
		bugLabel: {
			text: 'CH 05 · DEEP ARCHIVE',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.92
		},
		lowerThirdVariant: 'archival-plaque',
		lowerThirdGeometry: makeLowerThirdGeometry('black-panel', 'bottom-left'),
		stingSpec: {
			durationSeconds: 4.5,
			transitionType: 'fadeblack',
			audioTag: 'archive-tape-reel-v1',
			introHoldSeconds: 2.0,
			outroFadeSeconds: 0.75
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 06',
		channelNumber: 6,
		slug: 'desert-shack',
		name: 'Desert Shack',
		palette: {
			canvas: '#1a120b',
			panel: '#291d14',
			primary: '#f59e0b',
			secondary: '#ef4444',
			ink: '#fef3c7'
		},
		typography: {
			headlineFont: 'lato',
			bodyFont: 'inter',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 42,
			bodySizePx: 25
		},
		bugLabel: {
			text: 'CH 06 · DESERT SHACK',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.9
		},
		lowerThirdVariant: 'desert-slate',
		lowerThirdGeometry: makeLowerThirdGeometry('black-panel', 'bottom-left'),
		stingSpec: {
			durationSeconds: 3.5,
			transitionType: 'smoothleft',
			audioTag: 'desert-slide-guitar-v1',
			introHoldSeconds: 1.5,
			outroFadeSeconds: 0.5
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 07',
		channelNumber: 7,
		slug: 'eacc-tv',
		name: 'E/ACC TV',
		palette: {
			canvas: '#050814',
			panel: '#0c1326',
			primary: '#22d3ee',
			secondary: '#10b981',
			ink: '#ecfeff'
		},
		typography: {
			headlineFont: 'ibm-plex-sans',
			bodyFont: 'ibm-plex-sans',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 42,
			bodySizePx: 24
		},
		bugLabel: {
			text: 'CH 07 · E/ACC TV',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.92
		},
		lowerThirdVariant: 'telemetry-bar',
		lowerThirdGeometry: makeLowerThirdGeometry('black-panel', 'bottom-left'),
		stingSpec: {
			durationSeconds: 3.0,
			transitionType: 'radial',
			audioTag: 'eacc-pulse-ping-v1',
			introHoldSeconds: 1.25,
			outroFadeSeconds: 0.4
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 08',
		channelNumber: 8,
		slug: 'ensenada-beach',
		name: 'Ensenada Beach',
		palette: {
			canvas: '#071b26',
			panel: '#0d2c3d',
			primary: '#2dd4bf',
			secondary: '#fb7185',
			ink: '#f0fdfa'
		},
		typography: {
			headlineFont: 'poppins',
			bodyFont: 'lato',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 42,
			bodySizePx: 25
		},
		bugLabel: {
			text: 'CH 08 · ENSENADA',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.9
		},
		lowerThirdVariant: 'coastal-ribbon',
		lowerThirdGeometry: makeLowerThirdGeometry('lower-edge', 'bottom-left'),
		stingSpec: {
			durationSeconds: 3.5,
			transitionType: 'dissolve',
			audioTag: 'ensenada-surf-breeze-v1',
			introHoldSeconds: 1.5,
			outroFadeSeconds: 0.5
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 09',
		channelNumber: 9,
		slug: 'broadcastcubi-showcase',
		name: 'Broadcast Cubi Showcase',
		palette: {
			canvas: '#0f172a',
			panel: '#1e293b',
			primary: '#60a5fa',
			secondary: '#c084fc',
			ink: '#f8fafc'
		},
		typography: {
			headlineFont: 'inter',
			bodyFont: 'noto-sans',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 42,
			bodySizePx: 25
		},
		bugLabel: {
			text: 'CH 09 · CUBI SHOWCASE',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.92
		},
		lowerThirdVariant: 'showcase-badge',
		lowerThirdGeometry: makeLowerThirdGeometry('black-panel', 'bottom-left'),
		stingSpec: {
			durationSeconds: 3.5,
			transitionType: 'circleopen',
			audioTag: 'cubi-showcase-fanfare-v1',
			introHoldSeconds: 1.5,
			outroFadeSeconds: 0.5
		},
		safeArea: BROADCAST_SAFE_AREA
	},
	{
		channelCode: 'CH 10',
		channelNumber: 10,
		slug: 'ocme-originals',
		name: 'OCME World Cinema & Originals',
		palette: {
			canvas: '#111113',
			panel: '#1c1c21',
			primary: '#eab308',
			secondary: '#cbd5e1',
			ink: '#fafafa'
		},
		typography: {
			headlineFont: 'merriweather',
			bodyFont: 'inter',
			headlineWeight: 700,
			bodyWeight: 400,
			headlineSizePx: 44,
			bodySizePx: 25
		},
		bugLabel: {
			text: 'CH 10 · OCME ORIGINALS',
			anchor: 'top-right',
			insetNormalized: makeBugInset(),
			opacity: 0.92
		},
		lowerThirdVariant: 'cinema-ledger',
		lowerThirdGeometry: makeLowerThirdGeometry('black-panel', 'bottom-left'),
		stingSpec: {
			durationSeconds: 4.0,
			transitionType: 'fadeblack',
			audioTag: 'ocme-cinema-swell-v1',
			introHoldSeconds: 1.75,
			outroFadeSeconds: 0.6
		},
		safeArea: BROADCAST_SAFE_AREA
	}
] as const;

export function getChannelBrandPreset(
	channelCodeOrSlugOrNumber: string | number
): ChannelBrandPreset | undefined {
	if (typeof channelCodeOrSlugOrNumber === 'number') {
		return CHANNEL_BRAND_PRESETS.find((p) => p.channelNumber === channelCodeOrSlugOrNumber);
	}
	const needle = channelCodeOrSlugOrNumber.trim().toLowerCase();
	if (!needle) return undefined;
	return CHANNEL_BRAND_PRESETS.find(
		(p) =>
			p.channelCode.toLowerCase() === needle ||
			p.slug.toLowerCase() === needle ||
			String(p.channelNumber) === needle
	);
}

export function resolveChannelBrandPreset(
	channelCodeOrSlugOrNumber?: string | number | null
): ChannelBrandPreset {
	if (channelCodeOrSlugOrNumber !== undefined && channelCodeOrSlugOrNumber !== null) {
		const matched = getChannelBrandPreset(channelCodeOrSlugOrNumber);
		if (matched) return matched;
	}
	return CHANNEL_BRAND_PRESETS[0];
}
