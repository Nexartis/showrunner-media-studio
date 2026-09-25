// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

export const MEDIA_COMPILATION_TRANSITIONS = [
	'circleopen',
	'circleclose',
	'circlecrop',
	'dissolve',
	'smoothleft',
	'smoothright',
	'smoothup',
	'smoothdown',
	'fade',
	'fadeblack',
	'fadewhite',
	'wipeleft',
	'wiperight',
	'wipeup',
	'wipedown',
	'slideleft',
	'slideright',
	'slideup',
	'slidedown',
	'pixelize',
	'radial',
	'hblur'
] as const;

export type MediaCompilationTransitionType = (typeof MEDIA_COMPILATION_TRANSITIONS)[number];

export interface MutationContext {
	idempotencyKey: string;
	correlationId: string;
	expectedProjectRevision?: number;
}

export interface MediaCompilationTransitionInput {
	type: MediaCompilationTransitionType;
	durationSeconds: number;
}

export interface MediaCompilationLabelInput {
	headline: string;
	byline?: string;
	position?: 'bottom-left' | 'center' | 'bottom-right' | 'top-left';
	isPremiere?: boolean;
}

export interface MediaCompilationStationBugInput {
	filePath: string;
	position?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
	height?: number;
}

export interface MediaCompilationAudioTrackInput {
	id: string;
	filePath: string;
	role: 'voiceover' | 'music' | 'sfx' | 'ambience';
	volume?: number;
	duckMusic?: boolean;
}

export interface MediaCompilationSegmentInput {
	id: string;
	title: string;
	creatorDid: string;
	durationSeconds: number;
	filePath?: string;
	label?: MediaCompilationLabelInput;
	transitionToNext?: MediaCompilationTransitionInput;
}

export interface MediaCompilationPlanSegment {
	index: number;
	id: string;
	title: string;
	creatorDid: string;
	filePath: string;
	startTime: number;
	endTime: number;
	durationSeconds: number;
	label?: MediaCompilationLabelInput;
	transitionToNext?: MediaCompilationTransitionInput;
}

export interface MediaCompilationRenderPlan {
	compilationId: string;
	projectId: string;
	title: string;
	transitionType: MediaCompilationTransitionType;
	transitionDurationSeconds: number;
	totalDurationSeconds: number;
	segments: readonly MediaCompilationPlanSegment[];
	encoder?: 'software-h264' | 'mac-hardware-h264' | 'prores';
	loudnessNormalize?: boolean;
	targetLufs?: number;
	targetStandard?: 'streaming' | 'broadcast-tv';
	aspectRatio?: '16:9' | '9:16' | '1:1';
	reframeMode?: 'center-crop' | 'fit-pad';
	width?: number;
	height?: number;
	stationBug?: MediaCompilationStationBugInput;
	audioTracks?: readonly MediaCompilationAudioTrackInput[];
}

export interface MediaCompilationRenderArtifact {
	artifactUri: string;
	byteLength: number;
	sha256: string;
}

/**
 * Durable render port. `media_compilation_render` fails closed with
 * `production_adapter_unavailable` until an operator binds one, because a
 * compilation must never be reported `completed` without a backing artifact.
 */
export interface MediaCompilationRenderPort {
	render(plan: MediaCompilationRenderPlan): Promise<MediaCompilationRenderArtifact>;
}

export interface MediaMasterPublishPort {
	publish(input: MutationContext & {
		projectId: string;
		compilationId?: string;
		contentTitle?: string;
		creatorDid?: string;
		format?: string;
		genre?: string;
		isPremiere?: boolean;
	}): Promise<Record<string, unknown>>;
}

export * from '../showrunner/contracts.ts';
