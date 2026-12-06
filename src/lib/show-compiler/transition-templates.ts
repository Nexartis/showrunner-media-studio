// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

/**
 * Curated broadcast transition templates and contextual pacing advisor.
 *
 * Designed so transitions enhance broadcast flow and emotional pacing without
 * becoming distracting visual gimmicks. Every template maps to frame-exact
 * 30fps parameters that preserve cached segment rendering and broadcast
 * clock guarantees.
 */

export const BROADCAST_TRANSITION_TEMPLATE_IDS = [
	'standard_broadcast',
	'dramatic_breath',
	'gentle_linger',
	'tight_bumper',
	'hard_cut',
	'chapter_pause',
	'natural_tail'
] as const;

export type BroadcastTransitionTemplateId = (typeof BROADCAST_TRANSITION_TEMPLATE_IDS)[number];

export type AudioFadeCurve = 'tri' | 'exp' | 'qsin' | 'log';

export const VISUAL_TRANSITION_EFFECT_IDS = [
	'none',
	// Dissolves & Fades
	'fade',
	'dissolve',
	'fadeblack',
	'fadewhite',
	'hblur',
	'distance',
	// Wipes
	'smoothleft',
	'smoothright',
	'smoothup',
	'smoothdown',
	'wipeleft',
	'wiperight',
	'wipeup',
	'wipedown',
	// Slides
	'slideleft',
	'slideright',
	'slideup',
	'slidedown',
	// Iris, Doors & Stylized FX
	'circleopen',
	'circleclose',
	'circlecrop',
	'rectcrop',
	'vertopen',
	'vertclose',
	'horzopen',
	'horzclose',
	'radial',
	'pixelize'
] as const;

export type VisualTransitionEffectId = (typeof VISUAL_TRANSITION_EFFECT_IDS)[number];
export type VisualTransitionCategory = 'dissolves' | 'wipes' | 'slides' | 'stylized';

export interface VisualTransitionEffectMeta {
	readonly id: Exclude<VisualTransitionEffectId, 'none'>;
	readonly label: string;
	readonly shortLabel: string;
	readonly category: VisualTransitionCategory;
	readonly glyph: string;
	readonly defaultDurationSeconds: number;
	readonly description: string;
}

export const VISUAL_TRANSITION_EFFECTS: readonly VisualTransitionEffectMeta[] = [
	// Dissolves & Fades
	{
		id: 'fade',
		label: 'Crossfade',
		shortLabel: 'Crossfade',
		category: 'dissolves',
		glyph: '◐',
		defaultDurationSeconds: 0.75,
		description: 'Smooth linear opacity crossfade directly from clip A into clip B.'
	},
	{
		id: 'dissolve',
		label: 'Film Dissolve',
		shortLabel: 'Dissolve',
		category: 'dissolves',
		glyph: '░',
		defaultDurationSeconds: 0.9,
		description: 'Organic film-grain speckled dissolve between neighboring videos.'
	},
	{
		id: 'fadeblack',
		label: 'Dip to Black',
		shortLabel: 'Dip Black',
		category: 'dissolves',
		glyph: '◑',
		defaultDurationSeconds: 0.8,
		description: 'Seamless xfade dip through black without a static dead-air gap.'
	},
	{
		id: 'fadewhite',
		label: 'Flash to White',
		shortLabel: 'Flash White',
		category: 'dissolves',
		glyph: '✦',
		defaultDurationSeconds: 0.5,
		description: 'Bright exposure flash transition for high-energy drops and premieres.'
	},
	{
		id: 'hblur',
		label: 'Motion Blur Dissolve',
		shortLabel: 'Blur Swap',
		category: 'dissolves',
		glyph: '≈',
		defaultDurationSeconds: 0.65,
		description: 'Horizontal whip-blur crossfade that melts fast motion smoothly.'
	},
	{
		id: 'distance',
		label: 'Luma Morph',
		shortLabel: 'Luma Morph',
		category: 'dissolves',
		glyph: '◈',
		defaultDurationSeconds: 0.85,
		description: 'Luminance-keyed organic blend between bright and dark regions.'
	},
	// Wipes
	{
		id: 'smoothleft',
		label: 'Smooth Wipe Left',
		shortLabel: 'Soft ←',
		category: 'wipes',
		glyph: '◧',
		defaultDurationSeconds: 0.65,
		description: 'Feathered soft-edge sweep revealing the next video from the right.'
	},
	{
		id: 'smoothright',
		label: 'Smooth Wipe Right',
		shortLabel: 'Soft →',
		category: 'wipes',
		glyph: '◨',
		defaultDurationSeconds: 0.65,
		description: 'Feathered soft-edge sweep revealing the next video from the left.'
	},
	{
		id: 'smoothup',
		label: 'Smooth Wipe Up',
		shortLabel: 'Soft ↑',
		category: 'wipes',
		glyph: '⬒',
		defaultDurationSeconds: 0.65,
		description: 'Feathered vertical sweep rising smoothly from the bottom edge.'
	},
	{
		id: 'smoothdown',
		label: 'Smooth Wipe Down',
		shortLabel: 'Soft ↓',
		category: 'wipes',
		glyph: '⬓',
		defaultDurationSeconds: 0.65,
		description: 'Feathered vertical sweep descending smoothly from the top edge.'
	},
	{
		id: 'wipeleft',
		label: 'Hard Wipe Left',
		shortLabel: 'Wipe ←',
		category: 'wipes',
		glyph: '◅',
		defaultDurationSeconds: 0.5,
		description: 'Crisp broadcast hard-edge wipe sweeping right-to-left.'
	},
	{
		id: 'wiperight',
		label: 'Hard Wipe Right',
		shortLabel: 'Wipe →',
		category: 'wipes',
		glyph: '▻',
		defaultDurationSeconds: 0.5,
		description: 'Crisp broadcast hard-edge wipe sweeping left-to-right.'
	},
	{
		id: 'wipeup',
		label: 'Hard Wipe Up',
		shortLabel: 'Wipe ↑',
		category: 'wipes',
		glyph: '△',
		defaultDurationSeconds: 0.5,
		description: 'Crisp broadcast hard-edge wipe rising from the bottom.'
	},
	{
		id: 'wipedown',
		label: 'Hard Wipe Down',
		shortLabel: 'Wipe ↓',
		category: 'wipes',
		glyph: '▽',
		defaultDurationSeconds: 0.5,
		description: 'Crisp broadcast hard-edge wipe dropping from the top.'
	},
	// Slides
	{
		id: 'slideleft',
		label: 'Slide Left',
		shortLabel: 'Slide ←',
		category: 'slides',
		glyph: '⇐',
		defaultDurationSeconds: 0.55,
		description: 'Incoming video pushes in cleanly from the right edge.'
	},
	{
		id: 'slideright',
		label: 'Slide Right',
		shortLabel: 'Slide →',
		category: 'slides',
		glyph: '⇒',
		defaultDurationSeconds: 0.55,
		description: 'Incoming video pushes in cleanly from the left edge.'
	},
	{
		id: 'slideup',
		label: 'Slide Up',
		shortLabel: 'Slide ↑',
		category: 'slides',
		glyph: '⇑',
		defaultDurationSeconds: 0.55,
		description: 'Incoming video rises in from below like a stage curtain.'
	},
	{
		id: 'slidedown',
		label: 'Slide Down',
		shortLabel: 'Slide ↓',
		category: 'slides',
		glyph: '⇓',
		defaultDurationSeconds: 0.55,
		description: 'Incoming video drops in smoothly from the top.'
	},
	// Iris, Doors & Stylized FX
	{
		id: 'circleopen',
		label: 'Iris Open',
		shortLabel: 'Iris Open',
		category: 'stylized',
		glyph: '◎',
		defaultDurationSeconds: 0.75,
		description: 'Circular iris expands from center to reveal the next video.'
	},
	{
		id: 'circleclose',
		label: 'Iris Close',
		shortLabel: 'Iris Close',
		category: 'stylized',
		glyph: '◉',
		defaultDurationSeconds: 0.75,
		description: 'Circular iris contracts inward onto the next video.'
	},
	{
		id: 'circlecrop',
		label: 'Iris Pulse',
		shortLabel: 'Iris Pulse',
		category: 'stylized',
		glyph: '⊙',
		defaultDurationSeconds: 0.8,
		description: 'Classic circular squeeze through black and re-open into the next track.'
	},
	{
		id: 'rectcrop',
		label: 'Box Shutter',
		shortLabel: 'Box Crop',
		category: 'stylized',
		glyph: '▣',
		defaultDurationSeconds: 0.75,
		description: 'Rectangular cinema shutter squeeze and re-open.'
	},
	{
		id: 'vertopen',
		label: 'Vertical Split Open',
		shortLabel: 'Split ↕',
		category: 'stylized',
		glyph: '⇕',
		defaultDurationSeconds: 0.65,
		description: 'Frame splits open vertically from the center horizon.'
	},
	{
		id: 'vertclose',
		label: 'Vertical Split Close',
		shortLabel: 'Close ↕',
		category: 'stylized',
		glyph: '⬍',
		defaultDurationSeconds: 0.65,
		description: 'Top and bottom curtains close in onto the next video.'
	},
	{
		id: 'horzopen',
		label: 'Barn Doors Open',
		shortLabel: 'Doors ↔',
		category: 'stylized',
		glyph: '⇔',
		defaultDurationSeconds: 0.65,
		description: 'Center curtains part horizontally to reveal the next track.'
	},
	{
		id: 'horzclose',
		label: 'Barn Doors Close',
		shortLabel: 'Doors ⬌',
		category: 'stylized',
		glyph: '⬌',
		defaultDurationSeconds: 0.65,
		description: 'Left and right doors sweep inward onto the next video.'
	},
	{
		id: 'radial',
		label: 'Clock Wipe',
		shortLabel: 'Clock Wipe',
		category: 'stylized',
		glyph: '◔',
		defaultDurationSeconds: 0.85,
		description: '360° radar/clock sweep revealing the incoming video.'
	},
	{
		id: 'pixelize',
		label: 'Digital Pixelize',
		shortLabel: 'Pixelize',
		category: 'stylized',
		glyph: '⊞',
		defaultDurationSeconds: 0.7,
		description: 'Retro mosaic block dissolve — great for synthwave and electronic sets.'
	}
] as const;

export const TRANSITION_DIP_COLORS = ['black', 'white'] as const;
export type TransitionDipColor = (typeof TRANSITION_DIP_COLORS)[number];

export const TRANSITION_EDGE_EFFECTS = ['none', 'blur', 'desaturate', 'vignette'] as const;
export type TransitionEdgeEffect = (typeof TRANSITION_EDGE_EFFECTS)[number];

export const AUDIO_FADE_CURVE_OPTIONS: readonly {
	readonly id: AudioFadeCurve;
	readonly label: string;
	readonly hint: string;
}[] = [
	{ id: 'tri', label: 'Linear', hint: 'Even broadcast fade' },
	{ id: 'exp', label: 'Warm Exp', hint: 'Natural musical decay' },
	{ id: 'qsin', label: 'Smooth S', hint: 'Constant-power curve' },
	{ id: 'log', label: 'Fast Drop', hint: 'Quick punchy rolloff' }
] as const;

export const EDGE_EFFECT_OPTIONS: readonly {
	readonly id: TransitionEdgeEffect;
	readonly label: string;
	readonly hint: string;
}[] = [
	{ id: 'none', label: 'Clean', hint: 'No extra optical filter' },
	{ id: 'blur', label: 'Focus Blur', hint: 'Soft out-of-focus tail' },
	{ id: 'desaturate', label: 'Mono Drain', hint: 'Color drains to B&W on fade' },
	{ id: 'vignette', label: 'Vignette', hint: 'Cinematic edge darken on fade' }
] as const;

export interface CuratedTransitionCombo {
	readonly id: string;
	readonly label: string;
	readonly glyph: string;
	readonly badge: string;
	readonly spec: CueTransitionSpec;
}

export const CURATED_TRANSITION_COMBOS: readonly CuratedTransitionCombo[] = [
	{
		id: 'combo_crossfade',
		label: 'Smooth Crossfade',
		glyph: '◐',
		badge: '0.8s blend',
		spec: {
			templateId: 'standard_broadcast',
			visualEffect: 'fade',
			effectDurationSeconds: 0.8,
			audioCurve: 'qsin',
			source: 'operator'
		}
	},
	{
		id: 'combo_film_dissolve',
		label: 'Film Dissolve',
		glyph: '░',
		badge: '1.0s film',
		spec: {
			templateId: 'standard_broadcast',
			visualEffect: 'dissolve',
			effectDurationSeconds: 1.0,
			audioCurve: 'exp',
			source: 'operator'
		}
	},
	{
		id: 'combo_flash_white',
		label: 'Flash White Drop',
		glyph: '✦',
		badge: '0.45s flash',
		spec: {
			templateId: 'tight_bumper',
			visualEffect: 'fadewhite',
			effectDurationSeconds: 0.45,
			dipColor: 'white',
			audioCurve: 'qsin',
			source: 'operator'
		}
	},
	{
		id: 'combo_whip_wipe',
		label: 'Soft Whip Wipe',
		glyph: '◧',
		badge: '0.6s sweep',
		spec: {
			templateId: 'tight_bumper',
			visualEffect: 'smoothleft',
			effectDurationSeconds: 0.6,
			audioCurve: 'qsin',
			source: 'operator'
		}
	},
	{
		id: 'combo_motion_blur',
		label: 'Motion Blur Swap',
		glyph: '≈',
		badge: '0.65s blur',
		spec: {
			templateId: 'standard_broadcast',
			visualEffect: 'hblur',
			effectDurationSeconds: 0.65,
			audioCurve: 'qsin',
			source: 'operator'
		}
	},
	{
		id: 'combo_focus_breath',
		label: 'Focus Blur Breath',
		glyph: '◎',
		badge: '1.2s blur dip',
		spec: {
			templateId: 'dramatic_breath',
			visualEffect: 'none',
			edgeEffect: 'blur',
			fadeOutSeconds: 1.2,
			pauseSeconds: 1.4,
			fadeInSeconds: 0.5,
			audioCurve: 'exp',
			source: 'operator'
		}
	}
] as const;

export type EndingCadence = 'dramatic_tail' | 'hard_stop' | 'soft_fade' | 'ambient_hold';
export type OpeningCadence = 'cold_open' | 'fade_in' | 'ambient_build';
export type EnergyBand = 'chill' | 'mid' | 'upbeat' | 'high';

export interface BroadcastTransitionTemplate {
	readonly id: BroadcastTransitionTemplateId;
	readonly label: string;
	readonly shortBadge: string;
	readonly category: 'standard' | 'breathing' | 'energetic' | 'structural';
	readonly fadeOutSeconds: number;
	readonly holdLastFrameSeconds: number;
	readonly pauseSeconds: number;
	readonly fadeInSeconds: number;
	readonly audioCurve: AudioFadeCurve;
	readonly description: string;
	readonly bestFor: string;
}

export const BROADCAST_TRANSITION_TEMPLATES: readonly BroadcastTransitionTemplate[] = [
	{
		id: 'standard_broadcast',
		label: 'Standard Broadcast',
		shortBadge: '0.5s dip · 0.1s',
		category: 'standard',
		fadeOutSeconds: 0.5,
		holdLastFrameSeconds: 0,
		pauseSeconds: 0.1,
		fadeInSeconds: 0.5,
		audioCurve: 'tri',
		description: 'Clean 0.5s dip-to-black with a brief 0.1s broadcast breath.',
		bestFor: 'Default flow between consecutive music videos.'
	},
	{
		id: 'dramatic_breath',
		label: 'Dramatic Breath',
		shortBadge: '1.2s fade · 1.8s breath',
		category: 'breathing',
		fadeOutSeconds: 1.2,
		holdLastFrameSeconds: 0,
		pauseSeconds: 1.8,
		fadeInSeconds: 0.4,
		audioCurve: 'exp',
		description: 'Slow exponential fade-out into a 1.8s black pause so emotional or dramatic endings can land.',
		bestFor: 'Ballads, cinematic finales, spiritual tracks, or dramatic endings.'
	},
	{
		id: 'gentle_linger',
		label: 'Gentle Linger (Hold Frame)',
		shortBadge: '0.6s hold · 1.0s fade',
		category: 'breathing',
		fadeOutSeconds: 1.0,
		holdLastFrameSeconds: 0.6,
		pauseSeconds: 1.0,
		fadeInSeconds: 0.4,
		audioCurve: 'exp',
		description: 'Holds the final frame briefly (0.6s) before melting to black with a 1.0s pause.',
		bestFor: 'Abrupt or striking final frames that would feel cut off without poise.'
	},
	{
		id: 'tight_bumper',
		label: 'Tight Bumper Snap',
		shortBadge: '0.15s snap · 0.05s',
		category: 'energetic',
		fadeOutSeconds: 0.15,
		holdLastFrameSeconds: 0,
		pauseSeconds: 0.05,
		fadeInSeconds: 0.15,
		audioCurve: 'qsin',
		description: 'Crisp, fast micro-dip that preserves broadcast energy through bumpers and drops.',
		bestFor: 'Station bumpers, idents, and high-tempo handoffs.'
	},
	{
		id: 'hard_cut',
		label: 'Clean Hard Cut',
		shortBadge: 'Hard cut · 0.0s',
		category: 'energetic',
		fadeOutSeconds: 0,
		holdLastFrameSeconds: 0,
		pauseSeconds: 0,
		fadeInSeconds: 0,
		audioCurve: 'tri',
		description: 'Zero-gap instant cut with no fade — maximum rhythmic slam.',
		bestFor: 'World Premiere drops slamming directly into a cold-open track.'
	},
	{
		id: 'chapter_pause',
		label: 'Act / Chapter Pause',
		shortBadge: '1.0s fade · 2.5s hold',
		category: 'structural',
		fadeOutSeconds: 1.0,
		holdLastFrameSeconds: 0,
		pauseSeconds: 2.5,
		fadeInSeconds: 0.8,
		audioCurve: 'exp',
		description: 'Deliberate 2.5s dark chapter reset separating distinct thematic acts.',
		bestFor: 'Shifting between major show blocks (e.g., High-Energy → Holiday/Acoustic Act).'
	},
	{
		id: 'natural_tail',
		label: 'Respect Natural Fade',
		shortBadge: '0.15s clean · 0.25s',
		category: 'standard',
		fadeOutSeconds: 0.15,
		holdLastFrameSeconds: 0,
		pauseSeconds: 0.25,
		fadeInSeconds: 0.2,
		audioCurve: 'tri',
		description: 'Micro safety fade so videos that already fade to black do not double-fade into dead air.',
		bestFor: 'Videos with built-in visual fade-outs and decaying audio tails.'
	}
] as const;

const TEMPLATE_BY_ID = new Map<BroadcastTransitionTemplateId, BroadcastTransitionTemplate>(
	BROADCAST_TRANSITION_TEMPLATES.map((template) => [template.id, template])
);

const VISUAL_EFFECT_BY_ID = new Map<
	Exclude<VisualTransitionEffectId, 'none'>,
	VisualTransitionEffectMeta
>(VISUAL_TRANSITION_EFFECTS.map((fx) => [fx.id, fx]));

export interface CueTransitionSpec {
	templateId: BroadcastTransitionTemplateId;
	fadeOutSeconds?: number;
	holdLastFrameSeconds?: number;
	pauseSeconds?: number;
	fadeInSeconds?: number;
	audioCurve?: AudioFadeCurve;
	visualEffect?: VisualTransitionEffectId;
	effectDurationSeconds?: number;
	dipColor?: TransitionDipColor;
	edgeEffect?: TransitionEdgeEffect;
	rationale?: string;
	source?: 'auto' | 'agent' | 'operator';
}

export interface ResolvedBoundaryTransition {
	templateId: BroadcastTransitionTemplateId;
	label: string;
	shortBadge: string;
	fadeOutSeconds: number;
	holdLastFrameSeconds: number;
	pauseSeconds: number;
	fadeInSeconds: number;
	audioCurve: AudioFadeCurve;
	visualEffect: VisualTransitionEffectId;
	effectDurationSeconds: number;
	xfadeFrames: number;
	dipColor: TransitionDipColor;
	edgeEffect: TransitionEdgeEffect;
	fadeOutFrames: number;
	holdLastFrameFrames: number;
	pauseFrames: number;
	fadeInFrames: number;
	rationale?: string;
	source?: 'auto' | 'agent' | 'operator';
}

export function isBroadcastTransitionTemplateId(value: unknown): value is BroadcastTransitionTemplateId {
	return typeof value === 'string' && TEMPLATE_BY_ID.has(value as BroadcastTransitionTemplateId);
}

export function isVisualTransitionEffectId(value: unknown): value is VisualTransitionEffectId {
	return value === 'none' || (typeof value === 'string' && VISUAL_EFFECT_BY_ID.has(value as Exclude<VisualTransitionEffectId, 'none'>));
}

export function isTransitionDipColor(value: unknown): value is TransitionDipColor {
	return value === 'black' || value === 'white';
}

export function isTransitionEdgeEffect(value: unknown): value is TransitionEdgeEffect {
	return value === 'none' || value === 'blur' || value === 'desaturate' || value === 'vignette';
}

export function getVisualTransitionEffect(
	effectId?: VisualTransitionEffectId | string | null
): VisualTransitionEffectMeta | null {
	if (!effectId || effectId === 'none') return null;
	return VISUAL_EFFECT_BY_ID.get(effectId as Exclude<VisualTransitionEffectId, 'none'>) ?? null;
}

export function getTransitionTemplate(
	templateId?: BroadcastTransitionTemplateId | string | null
): BroadcastTransitionTemplate {
	if (isBroadcastTransitionTemplateId(templateId)) {
		return TEMPLATE_BY_ID.get(templateId)!;
	}
	return TEMPLATE_BY_ID.get('standard_broadcast')!;
}

function clampSeconds(value: number | undefined, fallback: number, max: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback;
	return Math.min(max, Math.round(value * 100) / 100);
}

export function resolveBoundaryTransition(
	spec: CueTransitionSpec | undefined | null,
	fps = 30,
	fallbackTemplateId: BroadcastTransitionTemplateId = 'standard_broadcast'
): ResolvedBoundaryTransition {
	const template = getTransitionTemplate(spec?.templateId ?? fallbackTemplateId);
	const visualEffect: VisualTransitionEffectId = isVisualTransitionEffectId(spec?.visualEffect)
		? spec.visualEffect
		: 'none';
	const effectMeta = getVisualTransitionEffect(visualEffect);
	const rawEffectDur =
		visualEffect !== 'none'
			? clampSeconds(
					spec?.effectDurationSeconds,
					effectMeta?.defaultDurationSeconds ?? 0.75,
					3.0
				)
			: 0;
	const effectDurationSeconds = visualEffect !== 'none' ? Math.max(0.2, rawEffectDur) : 0;
	const dipColor: TransitionDipColor = isTransitionDipColor(spec?.dipColor) ? spec.dipColor : 'black';
	const edgeEffect: TransitionEdgeEffect = isTransitionEdgeEffect(spec?.edgeEffect)
		? spec.edgeEffect
		: 'none';
	const fadeOutSeconds = clampSeconds(spec?.fadeOutSeconds, template.fadeOutSeconds, 6);
	const holdLastFrameSeconds = clampSeconds(spec?.holdLastFrameSeconds, template.holdLastFrameSeconds, 4);
	const pauseSeconds = clampSeconds(spec?.pauseSeconds, template.pauseSeconds, 8);
	const fadeInSeconds = clampSeconds(spec?.fadeInSeconds, template.fadeInSeconds, 6);
	const audioCurve = spec?.audioCurve ?? template.audioCurve;
	return {
		templateId: template.id,
		label: effectMeta ? effectMeta.label : template.label,
		shortBadge: effectMeta
			? `${effectMeta.shortLabel} · ${effectDurationSeconds.toFixed(effectDurationSeconds % 1 === 0 ? 1 : 2)}s`
			: template.shortBadge,
		fadeOutSeconds,
		holdLastFrameSeconds,
		pauseSeconds,
		fadeInSeconds,
		audioCurve,
		visualEffect,
		effectDurationSeconds,
		xfadeFrames: visualEffect !== 'none' ? Math.round(effectDurationSeconds * fps) : 0,
		dipColor,
		edgeEffect,
		fadeOutFrames: Math.round(fadeOutSeconds * fps),
		holdLastFrameFrames: Math.round(holdLastFrameSeconds * fps),
		pauseFrames: Math.round(pauseSeconds * fps),
		fadeInFrames: Math.round(fadeInSeconds * fps),
		...(spec?.rationale ? { rationale: spec.rationale } : {}),
		...(spec?.source ? { source: spec.source } : {})
	};
}

export function formatTransitionGlyph(resolved: ResolvedBoundaryTransition): string {
	const effectMeta = getVisualTransitionEffect(resolved.visualEffect);
	if (effectMeta) return effectMeta.glyph;
	if (resolved.dipColor === 'white') return '✦';
	if (resolved.templateId === 'hard_cut') return '⚡';
	if (resolved.edgeEffect === 'blur') return '◎';
	if (resolved.edgeEffect === 'desaturate') return '◐';
	if (resolved.edgeEffect === 'vignette') return '▣';
	return '⇄';
}

export function formatTransitionSummaryBadge(resolved: ResolvedBoundaryTransition): string {
	const effectMeta = getVisualTransitionEffect(resolved.visualEffect);
	if (effectMeta) {
		const dur = `${Number(resolved.effectDurationSeconds.toFixed(2))}s`;
		return `${effectMeta.shortLabel} · ${dur}`;
	}
	const parts: string[] = [];
	if (resolved.fadeOutSeconds === 0 && resolved.pauseSeconds === 0 && resolved.fadeInSeconds === 0) {
		parts.push('Hard cut');
	} else {
		if (resolved.holdLastFrameSeconds > 0) parts.push(`${Number(resolved.holdLastFrameSeconds.toFixed(2))}s hold`);
		const dipPrefix = resolved.dipColor === 'white' ? 'flash' : 'dip';
		parts.push(`${Number(resolved.fadeOutSeconds.toFixed(2))}s ${dipPrefix}`);
		if (resolved.pauseSeconds > 0) parts.push(`${Number(resolved.pauseSeconds.toFixed(2))}s`);
	}
	if (resolved.edgeEffect !== 'none') {
		const fxName =
			resolved.edgeEffect === 'blur'
				? 'Blur'
				: resolved.edgeEffect === 'desaturate'
					? 'Mono'
					: 'Vignette';
		parts.push(fxName);
	}
	return parts.join(' · ');
}

export function isCustomTransitionSpec(
	spec: CueTransitionSpec | undefined | null,
	defaultTemplateId: BroadcastTransitionTemplateId
): boolean {
	if (!spec) return false;
	if (spec.visualEffect && spec.visualEffect !== 'none') return true;
	if (spec.dipColor && spec.dipColor !== 'black') return true;
	if (spec.edgeEffect && spec.edgeEffect !== 'none') return true;
	if (spec.templateId !== defaultTemplateId) return true;
	const tpl = getTransitionTemplate(defaultTemplateId);
	if (spec.fadeOutSeconds !== undefined && Math.abs(spec.fadeOutSeconds - tpl.fadeOutSeconds) > 0.001) return true;
	if (spec.holdLastFrameSeconds !== undefined && Math.abs(spec.holdLastFrameSeconds - tpl.holdLastFrameSeconds) > 0.001) return true;
	if (spec.pauseSeconds !== undefined && Math.abs(spec.pauseSeconds - tpl.pauseSeconds) > 0.001) return true;
	if (spec.fadeInSeconds !== undefined && Math.abs(spec.fadeInSeconds - tpl.fadeInSeconds) > 0.001) return true;
	if (spec.audioCurve !== undefined && spec.audioCurve !== tpl.audioCurve) return true;
	return false;
}

export interface BoundaryCueAnalysisContext {
	id: string;
	title?: string;
	name?: string;
	kind: 'clip' | 'bumper';
	role?: 'intro' | 'end' | 'premiere';
	durationSeconds?: number;
	genre?: string;
	bpm?: number;
	energyBand?: EnergyBand;
	endingCadence?: EndingCadence;
	openingCadence?: OpeningCadence;
	tailSilenceSeconds?: number;
	tailBlackSeconds?: number;
	headSilenceSeconds?: number;
	headBlackSeconds?: number;
	moods?: readonly string[];
	seasons?: readonly string[];
}

export interface TransitionSuggestion {
	index: number;
	fromId: string;
	fromTitle: string;
	toId: string;
	toTitle: string;
	currentTemplateId: BroadcastTransitionTemplateId;
	suggested: CueTransitionSpec;
	confidence: 'high' | 'medium' | 'low';
	isNonDefault: boolean;
	runtimeDeltaSeconds: number;
	reason: string;
}

const DRAMATIC_KEYWORDS =
	/\b(prayer|hallelujah|requiem|elegy|ballad|lullaby|farewell|goodbye|unfinished|acoustic|piano|angel|jesus|heaven|christmas|silent\s+night|cinematic|orchestral|tribute|memorial|emotional|slow)\b/i;

function labelOf(cue: BoundaryCueAnalysisContext): string {
	return (cue.title || cue.name || cue.id).trim();
}

function isDramaticContext(cue: BoundaryCueAnalysisContext): boolean {
	if (cue.endingCadence === 'dramatic_tail') return true;
	if (cue.energyBand === 'chill' && (cue.bpm === undefined || cue.bpm <= 95)) return true;
	const text = `${cue.title ?? ''} ${cue.name ?? ''} ${cue.genre ?? ''} ${(cue.moods ?? []).join(' ')}`;
	return DRAMATIC_KEYWORDS.test(text);
}

/**
 * Recommend a restrained, broadcast-appropriate transition template for the
 * boundary between `fromCue` and `toCue`, along with a clear rationale that an
 * agent can explain to the operator in chat.
 */
export function suggestTransitionForBoundary(
	fromCue: BoundaryCueAnalysisContext,
	toCue: BoundaryCueAnalysisContext,
	index: number,
	currentSpec?: CueTransitionSpec | null
): TransitionSuggestion {
	const current = resolveBoundaryTransition(currentSpec);
	const fromLabel = labelOf(fromCue);
	const toLabel = labelOf(toCue);

	let suggestedId: BroadcastTransitionTemplateId = 'standard_broadcast';
	let confidence: 'high' | 'medium' | 'low' = 'medium';
	let reason = 'Standard 0.5s broadcast dip keeps steady momentum between music videos.';

	// 1. World Premiere drop slamming into a premiere track
	if (fromCue.kind === 'bumper' && fromCue.role === 'premiere') {
		if (toCue.openingCadence === 'cold_open') {
			suggestedId = 'hard_cut';
			confidence = 'high';
			reason = `World Premiere drop into cold-open track "${toLabel}" hits hardest with a clean zero-gap hard cut.`;
		} else {
			suggestedId = 'tight_bumper';
			confidence = 'high';
			reason = `World Premiere drop into "${toLabel}" stays punchy with a tight 0.15s snap instead of a sluggish 0.5s fade.`;
		}
	}
	// 2. General bumper handoffs (bumper -> clip or clip -> bumper)
	else if (fromCue.kind === 'bumper') {
		suggestedId = 'tight_bumper';
		confidence = 'high';
		reason = `Station bumper "${fromLabel}" hands off cleanly into "${toLabel}" with a crisp 0.15s snap.`;
	}
	// 3. Dramatic / ballad ending before any next segment -> give breathing room!
	else if (
		fromCue.endingCadence === 'dramatic_tail' ||
		(isDramaticContext(fromCue) && fromCue.endingCadence !== 'hard_stop')
	) {
		suggestedId = 'dramatic_breath';
		confidence = fromCue.endingCadence === 'dramatic_tail' ? 'high' : 'medium';
		reason = `"${fromLabel}" has a dramatic/emotional ending — adding 1.8s breathing room prevents "${toLabel}" from cutting off the emotional moment.`;
	}
	// 4. Abrupt hard-stop ending into a slower or different-mood track -> gentle linger hold-frame
	else if (
		fromCue.endingCadence === 'hard_stop' &&
		toCue.kind === 'clip' &&
		(toCue.energyBand === 'chill' || isDramaticContext(toCue))
	) {
		suggestedId = 'gentle_linger';
		confidence = 'high';
		reason = `"${fromLabel}" ends abruptly at full energy while "${toLabel}" opens softly — a 0.6s final-frame hold and smooth fade prevents a jarring slam.`;
	}
	// 5. Major tonal / energy shift (High-energy -> Chill/Seasonal block) -> Chapter Pause
	else if (
		fromCue.kind === 'clip' &&
		toCue.kind === 'clip' &&
		fromCue.energyBand === 'high' &&
		toCue.energyBand === 'chill'
	) {
		suggestedId = 'chapter_pause';
		confidence = 'medium';
		reason = `Major energy shift from high-energy "${fromLabel}" into chill "${toLabel}" — a 2.5s chapter pause resets the room cleanly.`;
	}
	// 6. Clip already fades to black/silence naturally -> avoid double-fade dead air
	else if (
		fromCue.endingCadence === 'soft_fade' ||
		(typeof fromCue.tailBlackSeconds === 'number' && fromCue.tailBlackSeconds >= 0.6) ||
		(typeof fromCue.tailSilenceSeconds === 'number' && fromCue.tailSilenceSeconds >= 1.2)
	) {
		suggestedId = 'natural_tail';
		confidence = 'high';
		const tailSec = Math.max(fromCue.tailBlackSeconds ?? 0, fromCue.tailSilenceSeconds ?? 0);
		reason = `"${fromLabel}" already fades out cleanly (${tailSec.toFixed(1)}s tail) — using a micro-safety fade avoids double-fading into dead air.`;
	}
	// 7. High-energy clip handing off to a station bumper
	else if (toCue.kind === 'bumper' && (fromCue.energyBand === 'high' || fromCue.energyBand === 'upbeat')) {
		suggestedId = 'tight_bumper';
		confidence = 'medium';
		reason = `Upbeat track "${fromLabel}" into bumper "${toLabel}" maintains momentum with a tight 0.15s snap.`;
	}

	const target = getTransitionTemplate(suggestedId);
	const currentAdded = current.holdLastFrameSeconds + current.pauseSeconds;
	const suggestedAdded = target.holdLastFrameSeconds + target.pauseSeconds;
	const runtimeDeltaSeconds = Math.round((suggestedAdded - currentAdded) * 100) / 100;

	return {
		index,
		fromId: fromCue.id,
		fromTitle: fromLabel,
		toId: toCue.id,
		toTitle: toLabel,
		currentTemplateId: current.templateId,
		suggested: {
			templateId: target.id,
			fadeOutSeconds: target.fadeOutSeconds,
			holdLastFrameSeconds: target.holdLastFrameSeconds,
			pauseSeconds: target.pauseSeconds,
			fadeInSeconds: target.fadeInSeconds,
			audioCurve: target.audioCurve,
			rationale: reason,
			source: 'auto'
		},
		confidence,
		isNonDefault: target.id !== 'standard_broadcast',
		runtimeDeltaSeconds,
		reason
	};
}

export function suggestCompilationTransitions(
	cues: readonly (BoundaryCueAnalysisContext & { transitionToNext?: CueTransitionSpec | null })[]
): {
	suggestions: TransitionSuggestion[];
	recommendedChanges: TransitionSuggestion[];
	totalRuntimeDeltaSeconds: number;
	summary: string;
} {
	const suggestions: TransitionSuggestion[] = [];
	for (let i = 0; i < cues.length - 1; i += 1) {
		suggestions.push(suggestTransitionForBoundary(cues[i], cues[i + 1], i, cues[i].transitionToNext));
	}
	const recommendedChanges = suggestions.filter(
		(entry) => entry.suggested.templateId !== entry.currentTemplateId
	);
	const totalRuntimeDeltaSeconds =
		Math.round(recommendedChanges.reduce((sum, entry) => sum + entry.runtimeDeltaSeconds, 0) * 100) /
		100;
	const byTemplate = new Map<string, number>();
	for (const entry of recommendedChanges) {
		byTemplate.set(entry.suggested.templateId, (byTemplate.get(entry.suggested.templateId) ?? 0) + 1);
	}
	const breakdown = [...byTemplate.entries()]
		.map(([id, count]) => `${count}× ${getTransitionTemplate(id).label}`)
		.join(', ');
	const summary =
		recommendedChanges.length === 0
			? `All ${suggestions.length} boundaries are already aligned with recommended pacing templates.`
			: `Found ${recommendedChanges.length} pacing refinements across ${suggestions.length} boundaries (${breakdown}; net runtime ${totalRuntimeDeltaSeconds >= 0 ? '+' : ''}${totalRuntimeDeltaSeconds.toFixed(1)}s).`;
	return { suggestions, recommendedChanges, totalRuntimeDeltaSeconds, summary };
}
