// SPDX-License-Identifier: MIT
import {
	formatOriginAttributionCredit,
	sanitizeOriginCustodianName,
	validateOriginAttribution,
	type OriginAttribution
} from '../origin-attribution.ts';

export type OverlayAnchor = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

export interface OverlayTiming {
	startSeconds: number;
	endSeconds?: number;
	/** Start this many seconds before the clip ends. Takes precedence over startSeconds. */
	startFromEndSeconds?: number;
	/** End this many seconds before the clip ends. Takes precedence over endSeconds. */
	endBeforeEndSeconds?: number;
	fadeInSeconds: number;
	fadeOutSeconds: number;
}

export interface OverlayKeyframe {
	timeSeconds: number;
	x: number;
	y: number;
}

interface OverlayBase {
	id: string;
	anchor: OverlayAnchor;
	margin: number;
	opacity: number;
	x?: number;
	y?: number;
	rotationDegrees?: number;
	timing: OverlayTiming;
	keyframes?: OverlayKeyframe[];
}

export interface LogoOverlay extends OverlayBase {
	kind: 'logo';
	assetId: string;
	width: number;
	role?: 'logo' | 'artwork' | 'qr';
	height?: number;
}

export interface BarOverlay extends OverlayBase {
	kind: 'bar';
	width: number;
	height: number;
	color: string;
	assetId: string;
}

export type AttributionLayout = 'stacked' | 'handle-only' | 'inline' | 'title-card';
export type AttributionStylePreset = 'clean' | 'black-panel' | 'lower-edge';

export type TextFontFamily =
	| 'roboto'
	| 'open-sans'
	| 'lato'
	| 'montserrat'
	| 'poppins'
	| 'inter'
	| 'noto-sans'
	| 'raleway'
	| 'source-sans-3'
	| 'nunito-sans'
	| 'ibm-plex-sans'
	| 'merriweather';

export type TextFontWeight = 400 | 700;
export type TextCase = 'normal' | 'uppercase' | 'lowercase' | 'title';
export type TextAlign = 'left' | 'center' | 'right';

export interface ResolvedTextStyle {
	fontFamily: TextFontFamily;
	fontWeight: TextFontWeight;
	italic: boolean;
	textCase: TextCase;
	fontSizePx: number;
	color: string;
	lineSpacingPx: number;
	textAlign: TextAlign;
	opacity: number;
}

export interface AttributionFields {
	title: string;
	creator: string;
	platform: string;
	handles: string;
	originAttribution?: OriginAttribution | null;
	custodianName?: string | null;
}

export interface TextOverlay extends OverlayBase {
	kind: 'text';
	content: string;
	fontFamily: TextFontFamily | string;
	fontWeight: TextFontWeight;
	fontSizePixels: number;
	color: string;
	align: 'left' | 'center' | 'right';
	italic?: boolean;
	textCase?: TextCase;
	role?: 'attribution' | 'custom';
	attribution?: AttributionFields;
	attributionLayout?: AttributionLayout;
	stylePreset?: AttributionStylePreset;
}

export type FinishingOverlay = LogoOverlay | TextOverlay | BarOverlay;

export type FinishingOutputPreset = 'source' | 'vertical' | 'square' | 'landscape';
export type FinishingOutputFit = 'pad' | 'blur';
export type FinishingEncoder = 'software-h264' | 'mac-hardware-h264';

export interface FinishingOutputSettings {
	preset: FinishingOutputPreset;
	fit: FinishingOutputFit;
	normalizeAudio: boolean;
	autoCaptions: boolean;
	captionsModel: 'base' | 'small';
	encoder: FinishingEncoder;
	metadataTitle?: string;
	metadataComment?: string;
}

export interface FinishingFrameProfile {
	width: number;
	height: number;
	fps: number;
}

export interface FinishingLoudnessProfile {
	targetLufs: number;
	toleranceLu: number;
	maxTruePeakDb: number;
	standard?: 'broadcast-tv' | 'streaming';
}

export interface FinishingSafeInsets {
	titleSafe: number;
	actionSafe: number;
}

export interface FinishingProfile {
	schema: 'aimvs-media-finishing/v1';
	id: string;
	name: string;
	revision?: string;
	frame?: FinishingFrameProfile;
	loudness?: FinishingLoudnessProfile;
	safeInsets?: FinishingSafeInsets;
	safeArea: 'broadcast' | 'tiktok' | 'reels' | 'shorts' | 'none';
	overlays: FinishingOverlay[];
	video: {
		brightness: number;
		contrast: number;
		saturation: number;
		blur: number;
		grayscale: boolean;
	};
	/** Optional on persisted v1 drafts so pre-convergence projects keep loading. */
	output?: FinishingOutputSettings;
	/** Content classification and broadcast presentation metadata */
	format?: 'music_video' | 'short_film' | 'feature_film' | 'bumper' | 'interview' | 'documentary' | 'short-episodic';
	premiere?: 'none' | 'world_premiere' | 'channel_premiere' | 'exclusive';
	genre?: string;
}

export const DEFAULT_FINISHING_OUTPUT: FinishingOutputSettings = {
	preset: 'source',
	fit: 'pad',
	normalizeAudio: false,
	autoCaptions: false,
	captionsModel: 'base',
	encoder: 'software-h264'
};

export function createDefaultFinishingProfile(): FinishingProfile {
	return {
		schema: 'aimvs-media-finishing/v1',
		id: 'channel-broadcast-default',
		name: 'Channel broadcast default',
		safeArea: 'broadcast',
		overlays: [],
		video: { brightness: 0, contrast: 1, saturation: 1, blur: 0, grayscale: false },
		output: { ...DEFAULT_FINISHING_OUTPUT }
	};
}

export function normalizeFinishingProfile(profile: FinishingProfile): FinishingProfile {
	return {
		...profile,
		overlays: profile.overlays.map((overlay) => ({
			...overlay,
			timing: { ...overlay.timing },
			...(overlay.kind === 'text' && overlay.attribution
				? {
						attribution: {
							...overlay.attribution,
							...(overlay.attribution.custodianName !== undefined &&
							overlay.attribution.custodianName !== null
								? {
										custodianName: sanitizeOriginCustodianName(
											overlay.attribution.custodianName
										)
									}
								: {}),
							...(overlay.attribution.originAttribution
								? { originAttribution: { ...overlay.attribution.originAttribution } }
								: {})
						}
					}
				: {}),
			...(overlay.keyframes
				? { keyframes: overlay.keyframes.map((keyframe) => ({ ...keyframe })) }
				: {})
		})),
		video: { ...profile.video },
		output: { ...DEFAULT_FINISHING_OUTPUT, ...profile.output },
		...(profile.frame ? { frame: { ...profile.frame } } : {}),
		...(profile.loudness ? { loudness: { ...profile.loudness } } : {}),
		...(profile.safeInsets ? { safeInsets: { ...profile.safeInsets } } : {})
	};
}

function platformHandle(fields: AttributionFields): string {
	const platform = fields.platform.trim().replace(/:$/u, '');
	const handles = fields.handles.trim();
	return [platform ? `${platform}:` : '', handles].filter(Boolean).join(' ');
}

export function attributionContent(
	fields: AttributionFields,
	layout: AttributionLayout = 'stacked'
): string {
	if (fields.originAttribution) {
		const credit = formatOriginAttributionCredit(fields.originAttribution, fields.custodianName);
		if (layout === 'handle-only') return credit.licenseLine;
		if (layout === 'inline') {
			return [credit.headline, credit.byline, credit.licenseLine].filter(Boolean).join(' | ');
		}
		if (layout === 'title-card') {
			return [credit.headline, credit.byline].filter(Boolean).join('\n');
		}
		return credit.text;
	}
	if (layout === 'handle-only') return platformHandle(fields);
	if (layout === 'inline') {
		return [fields.title.trim(), fields.creator.trim(), platformHandle(fields)]
			.filter(Boolean)
			.join(' | ');
	}
	if (layout === 'title-card') {
		return [fields.title.trim(), fields.creator.trim() ? `A film by ${fields.creator.trim()}` : '']
			.filter(Boolean)
			.join('\n');
	}
	return [fields.title.trim(), fields.creator.trim(), platformHandle(fields)]
		.filter(Boolean)
		.join('\n');
}

export function finishingOverlayText(overlay: TextOverlay): string {
	return overlay.role === 'attribution' && overlay.attribution
		? attributionContent(overlay.attribution, overlay.attributionLayout)
		: overlay.content;
}

export function resolveOverlayTiming(
	timing: OverlayTiming,
	durationSeconds: number
): OverlayTiming {
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0)
		throw new Error('finishing_duration_invalid');
	const startSeconds =
		timing.startFromEndSeconds === undefined
			? timing.startSeconds
			: Math.max(0, durationSeconds - timing.startFromEndSeconds);
	const endSeconds =
		timing.endBeforeEndSeconds === undefined
			? (timing.endSeconds ?? durationSeconds)
			: Math.max(startSeconds, durationSeconds - timing.endBeforeEndSeconds);
	return {
		startSeconds: Math.min(startSeconds, durationSeconds),
		endSeconds: Math.min(endSeconds, durationSeconds),
		fadeInSeconds: timing.fadeInSeconds,
		fadeOutSeconds: timing.fadeOutSeconds
	};
}

function inRange(value: number, minimum: number, maximum: number): boolean {
	return Number.isFinite(value) && value >= minimum && value <= maximum;
}

export function validateFinishingProfile(profile: FinishingProfile): string[] {
	const errors: string[] = [];
	const normalized = normalizeFinishingProfile(profile);
	if (profile.schema !== 'aimvs-media-finishing/v1') errors.push('unsupported finishing schema');
	if (!profile.id.trim()) errors.push('profile id is required');
	if (!profile.name.trim()) errors.push('profile name is required');
	if (!inRange(profile.video.brightness, -1, 1)) errors.push('brightness must be within -1..1');
	if (!inRange(profile.video.contrast, 0, 3)) errors.push('contrast must be within 0..3');
	if (!inRange(profile.video.saturation, 0, 3)) errors.push('saturation must be within 0..3');
	if (!inRange(profile.video.blur, 0, 100)) errors.push('blur must be within 0..100');
	if (!['source', 'vertical', 'square', 'landscape'].includes(normalized.output!.preset))
		errors.push('output preset is invalid');
	if (!['pad', 'blur'].includes(normalized.output!.fit)) errors.push('output fit is invalid');
	if (!['software-h264', 'mac-hardware-h264'].includes(normalized.output!.encoder))
		errors.push('output encoder is invalid');
	if (!['base', 'small'].includes(normalized.output!.captionsModel))
		errors.push('captions model is invalid');
	if (profile.revision !== undefined && !profile.revision.trim())
		errors.push('profile revision must be non-empty when set');
	if (profile.frame !== undefined) {
		if (!Number.isSafeInteger(profile.frame.width) || profile.frame.width <= 0)
			errors.push('frame width must be a positive integer');
		if (!Number.isSafeInteger(profile.frame.height) || profile.frame.height <= 0)
			errors.push('frame height must be a positive integer');
		if (!Number.isSafeInteger(profile.frame.fps) || !inRange(profile.frame.fps, 1, 240))
			errors.push('frame fps must be within 1..240');
	}
	if (profile.loudness !== undefined) {
		if (!inRange(profile.loudness.targetLufs, -70, 0))
			errors.push('loudness target must be within -70..0');
		if (!inRange(profile.loudness.toleranceLu, 0, 20))
			errors.push('loudness tolerance must be within 0..20');
		if (!inRange(profile.loudness.maxTruePeakDb, -60, 0))
			errors.push('max true peak must be within -60..0');
	}
	if (profile.safeInsets !== undefined) {
		if (!inRange(profile.safeInsets.titleSafe, 0, 1))
			errors.push('title-safe inset must be within 0..1');
		if (!inRange(profile.safeInsets.actionSafe, 0, 1))
			errors.push('action-safe inset must be within 0..1');
		if (profile.safeInsets.titleSafe > profile.safeInsets.actionSafe)
			errors.push('title-safe inset must not exceed action-safe inset');
	}
	const ids = new Set<string>();
	profile.overlays.forEach((overlay, index) => {
		if (!overlay.id.trim()) errors.push(`overlay ${index}: id is required`);
		if (ids.has(overlay.id)) errors.push(`overlay ${index}: id must be unique`);
		ids.add(overlay.id);
		if (!inRange(overlay.margin, 0, 1)) errors.push(`overlay ${index}: margin must be within 0..1`);
		if (!inRange(overlay.opacity, 0, 1))
			errors.push(`overlay ${index}: opacity must be within 0..1`);
		if (overlay.x !== undefined && !inRange(overlay.x, 0, 1))
			errors.push(`overlay ${index}: x must be within 0..1`);
		if (overlay.y !== undefined && !inRange(overlay.y, 0, 1))
			errors.push(`overlay ${index}: y must be within 0..1`);
		if (!inRange(overlay.timing.startSeconds, 0, Number.MAX_SAFE_INTEGER))
			errors.push(`overlay ${index}: invalid start time`);
		if (
			overlay.timing.endSeconds !== undefined &&
			!inRange(overlay.timing.endSeconds, 0, Number.MAX_SAFE_INTEGER)
		)
			errors.push(`overlay ${index}: invalid end time`);
		if (!inRange(overlay.timing.fadeInSeconds, 0, Number.MAX_SAFE_INTEGER))
			errors.push(`overlay ${index}: invalid fade-in duration`);
		if (!inRange(overlay.timing.fadeOutSeconds, 0, Number.MAX_SAFE_INTEGER))
			errors.push(`overlay ${index}: invalid fade-out duration`);
		if (
			overlay.timing.startFromEndSeconds !== undefined &&
			!inRange(overlay.timing.startFromEndSeconds, 0, Number.MAX_SAFE_INTEGER)
		)
			errors.push(`overlay ${index}: invalid start-from-end time`);
		if (
			overlay.timing.endBeforeEndSeconds !== undefined &&
			!inRange(overlay.timing.endBeforeEndSeconds, 0, Number.MAX_SAFE_INTEGER)
		)
			errors.push(`overlay ${index}: invalid end-before-end time`);
		if (overlay.timing.startFromEndSeconds !== undefined && overlay.timing.startSeconds !== 0)
			errors.push(`overlay ${index}: start time must be 0 when start-from-end is set`);
		if (overlay.timing.endBeforeEndSeconds !== undefined && overlay.timing.endSeconds !== undefined)
			errors.push(`overlay ${index}: end time must be omitted when end-before-end is set`);
		if (
			overlay.timing.startFromEndSeconds !== undefined &&
			overlay.timing.endBeforeEndSeconds !== undefined &&
			overlay.timing.startFromEndSeconds <= overlay.timing.endBeforeEndSeconds
		)
			errors.push(`overlay ${index}: start-from-end must exceed end-before-end`);
		if (
			overlay.timing.startFromEndSeconds === undefined &&
			overlay.timing.endSeconds !== undefined &&
			overlay.timing.endSeconds < overlay.timing.startSeconds
		)
			errors.push(`overlay ${index}: end time precedes start time`);
		if (overlay.kind === 'logo' && (!overlay.assetId.trim() || !inRange(overlay.width, 0.001, 1)))
			errors.push(`overlay ${index}: invalid logo`);
		if (
			overlay.kind === 'logo' &&
			overlay.role !== undefined &&
			!['logo', 'artwork', 'qr'].includes(overlay.role)
		)
			errors.push(`overlay ${index}: invalid logo role`);
		if (overlay.kind === 'bar') {
			if (!Number.isFinite(overlay.width) || overlay.width <= 0)
				errors.push(`overlay ${index}: bar width must be positive`);
			if (!Number.isFinite(overlay.height) || overlay.height <= 0)
				errors.push(`overlay ${index}: bar height must be positive`);
			else if (!inRange(overlay.height, 16, 480))
				errors.push(`overlay ${index}: bar height must be within 16..480`);
		}
		if (overlay.kind === 'text') {
			if (!finishingOverlayText(overlay).trim() || overlay.fontSizePixels < 1)
				errors.push(`overlay ${index}: invalid text`);
			if (
				overlay.attributionLayout !== undefined &&
				!['stacked', 'handle-only', 'inline', 'title-card'].includes(overlay.attributionLayout)
			)
				errors.push(`overlay ${index}: attribution layout is invalid`);
			if (
				overlay.stylePreset !== undefined &&
				!['clean', 'black-panel', 'lower-edge'].includes(overlay.stylePreset)
			)
				errors.push(`overlay ${index}: attribution style is invalid`);
			if (overlay.role === 'attribution') {
				if (!overlay.attribution) errors.push(`overlay ${index}: attribution fields are required`);
				else if (overlay.attribution.originAttribution) {
					const originRes = validateOriginAttribution(overlay.attribution.originAttribution);
					if (!originRes.ok) {
						errors.push(`overlay ${index}: invalid origin attribution: ${originRes.error}`);
					}
				} else {
					if (!overlay.attribution.title.trim())
						errors.push(`overlay ${index}: attribution title is required`);
					if (!overlay.attribution.creator.trim())
						errors.push(`overlay ${index}: attribution creator is required`);
				}
			}
		}
		for (const frame of overlay.keyframes ?? []) {
			if (
				!inRange(frame.timeSeconds, 0, Number.MAX_SAFE_INTEGER) ||
				!inRange(frame.x, 0, 1) ||
				!inRange(frame.y, 0, 1)
			)
				errors.push(`overlay ${index}: invalid keyframe`);
		}
	});
	return errors;
}

function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalize);
	if (value === null || typeof value !== 'object') return value;
	return Object.fromEntries(
		Object.keys(value as Record<string, unknown>)
			.sort()
			.map((key) => [key, canonicalize((value as Record<string, unknown>)[key])])
	);
}

export function canonicalFinishingSnapshot(profile: FinishingProfile): string {
	const errors = validateFinishingProfile(profile);
	if (errors.length) throw new Error(`finishing_profile_invalid: ${errors.join('; ')}`);
	return JSON.stringify(canonicalize(normalizeFinishingProfile(profile)));
}
