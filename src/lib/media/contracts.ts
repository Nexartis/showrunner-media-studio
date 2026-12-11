// SPDX-License-Identifier: MIT
export type MediaContainer = 'mp4' | 'mov';
export type VideoCodec = 'h264' | 'hevc';
export type AudioCodec = 'aac' | 'pcm' | 'none';

export interface MediaProbe {
	container: MediaContainer;
	videoCodec: VideoCodec;
	pixelFormat: string;
	bitDepth: number;
	width: number;
	height: number;
	framesPerSecond: number;
	durationSeconds: number;
	audioCodec: AudioCodec;
	loudnessLufs?: number;
	truePeakDbtp?: number;
	fastStart?: boolean;
}

export interface CustodiedArtifact {
	custodyId: string;
	sha256: string;
	byteLength: number;
	privateLocator: string;
	probe: MediaProbe;
}

export interface FinishingProfile {
	id: string;
	revision: string;
	width: number;
	height: number;
	framesPerSecond: number;
	minDurationSeconds: number;
	maxDurationSeconds: number;
	targetLoudnessLufs: number;
	loudnessToleranceLu: number;
	maxTruePeakDbtp: number;
	titleSafePercent: number;
	actionSafePercent: number;
}

export const BUMPER_MIN_DURATION_SECONDS = 8;
export const BUMPER_MAX_DURATION_SECONDS = 30;

export function isBumperDurationSeconds(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		value >= BUMPER_MIN_DURATION_SECONDS &&
		value <= BUMPER_MAX_DURATION_SECONDS
	);
}

export const CHANNEL_BUMPER_PROFILE_V1: FinishingProfile = {
	id: 'ai-music-video-channel-bumper',
	revision: '1',
	width: 1920,
	height: 1080,
	framesPerSecond: 24,
	minDurationSeconds: BUMPER_MIN_DURATION_SECONDS,
	maxDurationSeconds: BUMPER_MAX_DURATION_SECONDS,
	targetLoudnessLufs: -24,
	loudnessToleranceLu: 2,
	maxTruePeakDbtp: -2,
	titleSafePercent: 0.8,
	actionSafePercent: 0.9
};

export interface FinishingManifest {
	schema: 'media-studio-finishing-manifest/v1';
	profileId: string;
	profileRevision: string;
	sourceCustodyId: string;
	sourceSha256: string;
	outputContainer: 'mp4';
	outputVideoCodec: 'h264';
	outputPixelFormat: 'yuv420p';
	outputAudioCodec: 'aac';
	command: readonly string[];
	createdAt: string;
}

/**
 * Unsigned, locally-produced evidence for a byte-changing finishing step.
 * This is deliberately not represented as a C2PA claim: the Studio has no
 * signing authority or provider manifest in the v1 fixture path.
 */
export interface DerivativeManifest {
	schema: 'media-studio-derivative-manifest/v1';
	claimFormat: 'unsigned-local-derivative-evidence';
	signedC2paClaim: false;
	relationship: 'derived-from';
	ingredient: {
		custodyId: string;
		sha256: string;
	};
	successor: {
		custodyId: string;
		sha256: string;
	};
	finishingManifestSha256: string;
	createdAt: string;
}

export interface QualityFinding {
	code: string;
	severity: 'blocker' | 'warning';
	message: string;
}

export interface QualityReport {
	schema: 'media-studio-quality-report/v1';
	profileId: string;
	profileRevision: string;
	artifactSha256: string;
	passed: boolean;
	findings: readonly QualityFinding[];
}
