export type OverlayAnchor = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

export interface OverlayTiming {
	startSeconds: number;
	endSeconds?: number;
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
}

export interface TextOverlay extends OverlayBase {
	kind: 'text';
	content: string;
	fontFamily: string;
	fontWeight: 400 | 700;
	fontSizePixels: number;
	color: string;
	align: 'left' | 'center' | 'right';
}

export type FinishingOverlay = LogoOverlay | TextOverlay;

export interface FinishingProfile {
	schema: 'aimvs-media-finishing/v1';
	id: string;
	name: string;
	safeArea: 'broadcast' | 'tiktok' | 'reels' | 'shorts' | 'none';
	overlays: FinishingOverlay[];
	video: {
		brightness: number;
		contrast: number;
		saturation: number;
		blur: number;
		grayscale: boolean;
	};
}

export function createDefaultFinishingProfile(): FinishingProfile {
	return {
		schema: 'aimvs-media-finishing/v1',
		id: 'channel-broadcast-default',
		name: 'Channel broadcast default',
		safeArea: 'broadcast',
		overlays: [],
		video: { brightness: 0, contrast: 1, saturation: 1, blur: 0, grayscale: false }
	};
}

function inRange(value: number, minimum: number, maximum: number): boolean {
	return Number.isFinite(value) && value >= minimum && value <= maximum;
}

export function validateFinishingProfile(profile: FinishingProfile): string[] {
	const errors: string[] = [];
	if (profile.schema !== 'aimvs-media-finishing/v1') errors.push('unsupported finishing schema');
	if (!profile.id.trim()) errors.push('profile id is required');
	if (!profile.name.trim()) errors.push('profile name is required');
	if (!inRange(profile.video.brightness, -1, 1)) errors.push('brightness must be within -1..1');
	if (!inRange(profile.video.contrast, 0, 3)) errors.push('contrast must be within 0..3');
	if (!inRange(profile.video.saturation, 0, 3)) errors.push('saturation must be within 0..3');
	if (!inRange(profile.video.blur, 0, 100)) errors.push('blur must be within 0..100');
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
			overlay.timing.endSeconds < overlay.timing.startSeconds
		)
			errors.push(`overlay ${index}: end time precedes start time`);
		if (overlay.kind === 'logo' && (!overlay.assetId.trim() || !inRange(overlay.width, 0.001, 1)))
			errors.push(`overlay ${index}: invalid logo`);
		if (overlay.kind === 'text' && (!overlay.content.trim() || overlay.fontSizePixels < 1))
			errors.push(`overlay ${index}: invalid text`);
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
	return JSON.stringify(canonicalize(profile));
}
