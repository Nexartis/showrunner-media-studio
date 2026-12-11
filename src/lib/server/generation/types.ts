// SPDX-License-Identifier: MIT
export type RasterPreset = 'sd-480' | 'hd-720' | 'full-hd-1080';
export type AspectRatio = '21:9' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16' | 'source';
export type OutputContainer = 'mp4' | 'mov';
export type GenerationDuration = number | 'automatic' | 'match-source';

export interface ImageGenerationReference {
	kind: 'image';
	custodyId: string;
	deliveryUrl: string;
	format: 'jpeg' | 'png' | 'webp' | 'bmp' | 'tiff' | 'gif' | 'heic' | 'heif';
	width: number;
	height: number;
	byteLength: number;
	containsRealPerson?: boolean;
}

export interface VideoGenerationReference {
	kind: 'video';
	custodyId: string;
	deliveryUrl: string;
	container: 'mp4' | 'mov';
	videoCodec: 'h264' | 'h265';
	audioCodec?: 'aac' | 'mp3';
	width: number;
	height: number;
	durationSeconds: number;
	framesPerSecond: number;
	byteLength: number;
	containsRealPerson?: boolean;
}

export interface AudioGenerationReference {
	kind: 'audio';
	custodyId: string;
	deliveryUrl: string;
	format: 'wav' | 'mp3';
	durationSeconds: number;
	byteLength: number;
}

export type GenerationReference =
	ImageGenerationReference | VideoGenerationReference | AudioGenerationReference;

/**
 * Durable reference identity admitted by the control plane. Delivery URLs are
 * deliberately absent: the generation Worker materializes a short-lived
 * capability from D1 immediately before provider submission.
 */
export interface AdmittedImageGenerationReference {
	kind: 'image';
	assetId: string;
	projectId: string;
	sha256: string;
}

export interface GenerationOutputSpec {
	raster: RasterPreset;
	aspectRatio: AspectRatio;
	duration: GenerationDuration;
	container: OutputContainer;
	generateAudio: boolean;
	watermark: boolean;
	returnLastFrame: boolean;
}

interface GenerationSpecBase {
	output: GenerationOutputSpec;
}

export interface TextGenerationSpec extends GenerationSpecBase {
	kind: 'text-to-video';
	prompt: string;
}

export interface KeyframeGenerationSpec extends GenerationSpecBase {
	kind: 'keyframe-to-video';
	prompt?: string;
	openingFrame: ImageGenerationReference;
	closingFrame?: ImageGenerationReference;
}

export interface ReferenceGenerationSpec extends GenerationSpecBase {
	kind: 'reference-to-video';
	intent: 'create' | 'edit' | 'extend';
	prompt?: string;
	references: GenerationReference[];
}

export type GenerationSpec = TextGenerationSpec | KeyframeGenerationSpec | ReferenceGenerationSpec;

export interface AdmittedKeyframeGenerationSpec extends GenerationSpecBase {
	kind: 'keyframe-to-video';
	prompt?: string;
	openingFrame: AdmittedImageGenerationReference;
	closingFrame?: AdmittedImageGenerationReference;
}

export interface AdmittedReferenceGenerationSpec extends GenerationSpecBase {
	kind: 'reference-to-video';
	intent: 'create' | 'edit' | 'extend';
	prompt?: string;
	references: AdmittedImageGenerationReference[];
}

export type AdmittedGenerationSpec =
	TextGenerationSpec | AdmittedKeyframeGenerationSpec | AdmittedReferenceGenerationSpec;

export interface SubmissionContext {
	safetyIdentifier: string;
	executionExpiresAfterSeconds?: number;
	priority?: number;
}

export type NormalizedProviderError = {
	httpStatus?: number;
	code?: string;
	message: string;
	requestId?: string;
	retryable: boolean;
};

export type ProviderSubmissionOutcome =
	| { outcome: 'accepted'; providerJobId: string }
	| { outcome: 'rejected'; error: NormalizedProviderError }
	| {
			outcome: 'submission_unknown';
			evidence: {
				reason: 'network_failure' | 'server_failure' | 'malformed_success_response';
				message: string;
				requestDigest?: string;
			};
	  };

export type ProviderJobStatus =
	'queued' | 'running' | 'cancelled' | 'succeeded' | 'failed' | 'expired';

export interface ProviderUsage {
	completionTokens: number;
	totalTokens: number;
}

export interface ProviderJobSnapshot {
	providerJobId: string;
	model: string;
	status: ProviderJobStatus;
	createdAt: number;
	updatedAt: number;
	output?: {
		videoUrl: string;
		lastFrameUrl?: string;
	};
	error?: {
		code: string;
		message: string;
	};
	usage?: ProviderUsage;
	media?: {
		durationSeconds?: number;
		frames?: number;
		framesPerSecond?: number;
		resolution?: string;
		aspectRatio?: string;
		outputContainer?: OutputContainer;
		generatedAudio?: boolean;
	};
	executionExpiresAfterSeconds?: number;
}

export type CancellationAttempt =
	| { outcome: 'confirmed'; snapshot: ProviderJobSnapshot }
	| {
			outcome: 'not_cancellable';
			reason: 'not_queued' | 'became_running';
			snapshot: ProviderJobSnapshot;
	  }
	| {
			outcome: 'completed_before_cancellation';
			snapshot: ProviderJobSnapshot;
	  }
	| {
			outcome: 'cancellation_unknown';
			message: string;
			previousSnapshot: ProviderJobSnapshot;
	  }
	| { outcome: 'rejected'; error: NormalizedProviderError };

export interface MediaGenerationProvider {
	submit(spec: GenerationSpec, context: SubmissionContext): Promise<ProviderSubmissionOutcome>;

	inspect(providerJobId: string): Promise<ProviderJobSnapshot>;

	requestCancellation(providerJobId: string): Promise<CancellationAttempt>;
}
