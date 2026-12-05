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

export interface CueTransitionSpec {
	templateId: BroadcastTransitionTemplateId;
	fadeOutSeconds?: number;
	holdLastFrameSeconds?: number;
	pauseSeconds?: number;
	fadeInSeconds?: number;
	audioCurve?: AudioFadeCurve;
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
	const fadeOutSeconds = clampSeconds(spec?.fadeOutSeconds, template.fadeOutSeconds, 6);
	const holdLastFrameSeconds = clampSeconds(spec?.holdLastFrameSeconds, template.holdLastFrameSeconds, 4);
	const pauseSeconds = clampSeconds(spec?.pauseSeconds, template.pauseSeconds, 8);
	const fadeInSeconds = clampSeconds(spec?.fadeInSeconds, template.fadeInSeconds, 6);
	const audioCurve = spec?.audioCurve ?? template.audioCurve;
	return {
		templateId: template.id,
		label: template.label,
		shortBadge: template.shortBadge,
		fadeOutSeconds,
		holdLastFrameSeconds,
		pauseSeconds,
		fadeInSeconds,
		audioCurve,
		fadeOutFrames: Math.round(fadeOutSeconds * fps),
		holdLastFrameFrames: Math.round(holdLastFrameSeconds * fps),
		pauseFrames: Math.round(pauseSeconds * fps),
		fadeInFrames: Math.round(fadeInSeconds * fps),
		...(spec?.rationale ? { rationale: spec.rationale } : {}),
		...(spec?.source ? { source: spec.source } : {})
	};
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
