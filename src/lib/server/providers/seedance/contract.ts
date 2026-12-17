// SPDX-License-Identifier: MIT
import type {
	AspectRatio,
	GenerationReference,
	GenerationSpec,
	ImageGenerationReference,
	SubmissionContext,
	VideoGenerationReference
} from '../../generation/types';

export const SEEDANCE_MODEL = 'dreamina-seedance-2-5-260628' as const;
export const SEEDANCE_DATA_PLANE_BASE = 'https://ark.ap-southeast.bytepluses.com/api/v3';
export const SEEDANCE_TASKS_PATH = '/contents/generations/tasks';
export const SEEDANCE_OUTPUT_FPS = 24;
export const SEEDANCE_MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

const MEGABYTE = 1_000_000;

export const SEEDANCE_OUTPUT_DIMENSIONS = {
	'480p': {
		'16:9': [854, 480],
		'4:3': [752, 560],
		'1:1': [640, 640],
		'3:4': [560, 752],
		'9:16': [480, 854],
		'21:9': [992, 432]
	},
	'720p': {
		'16:9': [1280, 720],
		'4:3': [1112, 834],
		'1:1': [960, 960],
		'3:4': [834, 1112],
		'9:16': [720, 1280],
		'21:9': [1470, 630]
	},
	'1080p': {
		'16:9': [1920, 1080],
		'4:3': [1664, 1248],
		'1:1': [1440, 1440],
		'3:4': [1248, 1664],
		'9:16': [1080, 1920],
		'21:9': [2206, 946]
	}
} as const;

export type SeedanceResolution = keyof typeof SEEDANCE_OUTPUT_DIMENSIONS;
export type SeedanceRatio = '21:9' | '16:9' | '4:3' | '1:1' | '3:4' | '9:16' | 'adaptive';
export type SeedanceTaskHint = 'auto' | 'reference' | 'edit' | 'extend';

export type SeedanceTextContent = {
	type: 'text';
	text: string;
};

export type SeedanceImageContent = {
	type: 'image_url';
	image_url: { url: string };
	role: 'first_frame' | 'last_frame' | 'reference_image';
};

export type SeedanceVideoContent = {
	type: 'video_url';
	video_url: { url: string };
	role: 'reference_video';
};

export type SeedanceAudioContent = {
	type: 'audio_url';
	audio_url: { url: string };
	role: 'reference_audio';
};

export type SeedanceContent =
	SeedanceTextContent | SeedanceImageContent | SeedanceVideoContent | SeedanceAudioContent;

export interface SeedanceCreateRequest {
	model: typeof SEEDANCE_MODEL;
	content: SeedanceContent[];
	omni_reference_task_type?: SeedanceTaskHint;
	resolution: SeedanceResolution;
	ratio: SeedanceRatio;
	duration: -1 | number;
	generate_audio: boolean;
	watermark: boolean;
	output_format: 'mp4' | 'mov';
	return_last_frame: boolean;
	service_tier: 'default';
	execution_expires_after?: number;
	priority?: number;
	safety_identifier: string;
}

export interface SeedanceCreateResponse {
	id: string;
}

export type SeedanceJobStatus =
	'queued' | 'running' | 'cancelled' | 'succeeded' | 'failed' | 'expired';

export interface SeedanceJobResponse {
	id: string;
	model: string;
	status: SeedanceJobStatus;
	content?: {
		video_url?: string;
		last_frame_url?: string;
	};
	error?: {
		code: string;
		message: string;
	} | null;
	usage?: {
		completion_tokens: number;
		total_tokens: number;
	};
	created_at: number;
	updated_at: number;
	execution_expires_after?: number;
	duration?: number;
	frames?: number;
	framespersecond?: number;
	generate_audio?: boolean;
	output_format?: 'mp4' | 'mov';
	priority?: number;
	ratio?: string;
	resolution?: string;
	safety_identifier?: string;
	service_tier?: string;
}

export class SeedanceContractError extends Error {
	readonly issues: readonly string[];

	constructor(issues: string[] | string) {
		const normalized = Array.isArray(issues) ? issues : [issues];
		super(normalized.join('; '));
		this.name = 'SeedanceContractError';
		this.issues = normalized;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertHttpsCapabilityUrl(url: string, label: string, issues: string[]): void {
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== 'https:') {
			issues.push(`${label} must use HTTPS`);
		}
		if (parsed.username || parsed.password) {
			issues.push(`${label} must not contain URL credentials`);
		}
	} catch {
		issues.push(`${label} must be an absolute URL`);
	}
}

function validateImage(image: ImageGenerationReference, label: string, issues: string[]): void {
	assertHttpsCapabilityUrl(image.deliveryUrl, label, issues);

	if (image.containsRealPerson) {
		issues.push(`${label} contains a real person, which is outside version 1 scope`);
	}
	if (image.width < 300 || image.width > 6000) {
		issues.push(`${label} width must be between 300 and 6000 pixels`);
	}
	if (image.height < 300 || image.height > 6000) {
		issues.push(`${label} height must be between 300 and 6000 pixels`);
	}

	const ratio = image.width / image.height;
	if (ratio < 0.4 || ratio > 2.5) {
		issues.push(`${label} aspect ratio must be between 0.4 and 2.5`);
	}
	if (image.byteLength <= 0 || image.byteLength >= 30 * MEGABYTE) {
		issues.push(`${label} must be smaller than 30 MB`);
	}
}

function validateVideo(
	video: VideoGenerationReference,
	label: string,
	minimumDuration: number,
	issues: string[]
): void {
	assertHttpsCapabilityUrl(video.deliveryUrl, label, issues);

	if (video.containsRealPerson) {
		issues.push(`${label} contains a real person, which is outside version 1 scope`);
	}
	if (video.durationSeconds < minimumDuration || video.durationSeconds > 30) {
		issues.push(`${label} duration must be between ${minimumDuration} and 30 seconds`);
	}
	if (video.width < 300 || video.width > 6000) {
		issues.push(`${label} width must be between 300 and 6000 pixels`);
	}
	if (video.height < 300 || video.height > 6000) {
		issues.push(`${label} height must be between 300 and 6000 pixels`);
	}

	const ratio = video.width / video.height;
	if (ratio < 0.4 || ratio > 2.5) {
		issues.push(`${label} aspect ratio must be between 0.4 and 2.5`);
	}

	const pixels = video.width * video.height;
	if (pixels < 407_696 || pixels > 8_295_044) {
		issues.push(`${label} total pixels must be between 407696 and 8295044`);
	}
	if (video.framesPerSecond < 24 || video.framesPerSecond > 60) {
		issues.push(`${label} frame rate must be between 24 and 60 fps`);
	}
	if (video.byteLength <= 0 || video.byteLength > 200 * MEGABYTE) {
		issues.push(`${label} must not exceed 200 MB`);
	}
}

function validateReferenceAssets(
	references: GenerationReference[],
	intent: 'create' | 'edit' | 'extend',
	issues: string[]
): void {
	const images = references.filter(
		(reference): reference is Extract<GenerationReference, { kind: 'image' }> =>
			reference.kind === 'image'
	);
	const videos = references.filter(
		(reference): reference is Extract<GenerationReference, { kind: 'video' }> =>
			reference.kind === 'video'
	);
	const audio = references.filter(
		(reference): reference is Extract<GenerationReference, { kind: 'audio' }> =>
			reference.kind === 'audio'
	);

	if (references.length === 0) issues.push('reference generation requires an asset');
	if (references.length > 50) issues.push('reference generation accepts at most 50 assets');
	if (images.length > 30) issues.push('reference generation accepts at most 30 images');
	if (videos.length > 10) issues.push('reference generation accepts at most 10 videos');
	if (audio.length > 10) issues.push('reference generation accepts at most 10 audio clips');
	if ((intent === 'edit' || intent === 'extend') && videos.length === 0) {
		issues.push(`${intent} generation requires at least one reference video`);
	}

	images.forEach((image, index) => validateImage(image, `reference image ${index + 1}`, issues));
	videos.forEach((video, index) =>
		validateVideo(video, `reference video ${index + 1}`, intent === 'edit' ? 4 : 2, issues)
	);
	audio.forEach((clip, index) => {
		assertHttpsCapabilityUrl(clip.deliveryUrl, `reference audio ${index + 1}`, issues);
		if (clip.durationSeconds < 2 || clip.durationSeconds > 30) {
			issues.push(`reference audio ${index + 1} duration must be between 2 and 30 seconds`);
		}
		if (clip.byteLength <= 0 || clip.byteLength > 15 * MEGABYTE) {
			issues.push(`reference audio ${index + 1} must not exceed 15 MB`);
		}
	});

	const totalVideoDuration = videos.reduce((total, video) => total + video.durationSeconds, 0);
	if (totalVideoDuration > 30) {
		issues.push('combined reference video duration must not exceed 30 seconds');
	}

	const totalAudioDuration = audio.reduce((total, clip) => total + clip.durationSeconds, 0);
	if (totalAudioDuration > 30) {
		issues.push('combined reference audio duration must not exceed 30 seconds');
	}
}

function mapResolution(raster: GenerationSpec['output']['raster']): SeedanceResolution {
	switch (raster) {
		case 'sd-480':
			return '480p';
		case 'hd-720':
			return '720p';
		case 'full-hd-1080':
			return '1080p';
	}
}

function mapRatio(ratio: AspectRatio): SeedanceRatio {
	return ratio === 'source' ? 'adaptive' : ratio;
}

function validateAndMapDuration(
	duration: GenerationSpec['output']['duration'],
	issues: string[]
): -1 | number {
	if (duration === 'automatic' || duration === 'match-source') return -1;

	if (!Number.isInteger(duration) || duration < 4 || duration > 30) {
		issues.push('output duration must be an integer from 4 through 30, or automatic');
	}
	return duration;
}

function textContent(prompt: string | undefined): SeedanceTextContent[] {
	const value = prompt?.trim();
	return value ? [{ type: 'text', text: value }] : [];
}

function referenceContent(reference: GenerationReference): SeedanceContent {
	switch (reference.kind) {
		case 'image':
			return {
				type: 'image_url',
				image_url: { url: reference.deliveryUrl },
				role: 'reference_image'
			};
		case 'video':
			return {
				type: 'video_url',
				video_url: { url: reference.deliveryUrl },
				role: 'reference_video'
			};
		case 'audio':
			return {
				type: 'audio_url',
				audio_url: { url: reference.deliveryUrl },
				role: 'reference_audio'
			};
	}
}

export function mapGenerationSpecToSeedanceRequest(
	spec: GenerationSpec,
	context: SubmissionContext
): SeedanceCreateRequest {
	const issues: string[] = [];
	const duration = validateAndMapDuration(spec.output.duration, issues);
	let ratio = mapRatio(spec.output.aspectRatio);
	let content: SeedanceContent[] = [];
	let taskHint: SeedanceTaskHint | undefined;

	if (
		context.safetyIdentifier.length === 0 ||
		context.safetyIdentifier.length > 64 ||
		!/^[\x20-\x7E]+$/.test(context.safetyIdentifier)
	) {
		issues.push('safety identifier must be 1-64 printable ASCII characters');
	}
	if (
		context.executionExpiresAfterSeconds !== undefined &&
		(!Number.isInteger(context.executionExpiresAfterSeconds) ||
			context.executionExpiresAfterSeconds < 3600 ||
			context.executionExpiresAfterSeconds > 259_200)
	) {
		issues.push('execution expiry must be an integer from 3600 through 259200 seconds');
	}
	if (
		context.priority !== undefined &&
		(!Number.isInteger(context.priority) || context.priority < 0 || context.priority > 9)
	) {
		issues.push('priority must be an integer from 0 through 9');
	}

	switch (spec.kind) {
		case 'text-to-video': {
			if (!spec.prompt.trim()) issues.push('text-to-video requires a prompt');
			if (spec.output.duration === 'match-source') {
				issues.push('text-to-video cannot match a source duration');
			}
			content = textContent(spec.prompt);
			break;
		}

		case 'keyframe-to-video': {
			validateImage(spec.openingFrame, 'opening frame', issues);
			if (spec.closingFrame) validateImage(spec.closingFrame, 'closing frame', issues);
			if (spec.output.aspectRatio !== 'source') {
				issues.push('keyframe generation requires source aspect ratio');
			}
			if (spec.output.duration === 'match-source') {
				issues.push('keyframe generation cannot match a source duration');
			}
			ratio = 'adaptive';
			content = [
				...textContent(spec.prompt),
				{
					type: 'image_url',
					image_url: { url: spec.openingFrame.deliveryUrl },
					role: 'first_frame'
				},
				...(spec.closingFrame
					? [
							{
								type: 'image_url' as const,
								image_url: { url: spec.closingFrame.deliveryUrl },
								role: 'last_frame' as const
							}
						]
					: [])
			];
			break;
		}

		case 'reference-to-video': {
			validateReferenceAssets(spec.references, spec.intent, issues);
			if ((spec.intent === 'edit' || spec.intent === 'extend') && !spec.prompt?.trim()) {
				issues.push(`${spec.intent} generation requires an explicit prompt`);
			}

			taskHint =
				spec.intent === 'create' ? 'reference' : spec.intent === 'edit' ? 'edit' : 'extend';

			if (spec.intent === 'edit') {
				if (spec.output.aspectRatio !== 'source') {
					issues.push('edit generation requires source aspect ratio');
				}
				if (spec.output.duration !== 'match-source') {
					issues.push('edit generation requires match-source duration');
				}
				ratio = 'adaptive';
			} else if (spec.intent === 'extend') {
				if (spec.output.aspectRatio !== 'source') {
					issues.push('extend generation requires source aspect ratio');
				}
				if (spec.output.duration === 'match-source') {
					issues.push('extend generation does not use match-source duration');
				}
				ratio = 'adaptive';
			} else if (spec.output.duration === 'match-source') {
				issues.push('reference creation does not use match-source duration');
			}

			content = [...textContent(spec.prompt), ...spec.references.map(referenceContent)];
			break;
		}
	}

	if (content.length === 0) issues.push('generation request content must not be empty');
	if (issues.length > 0) throw new SeedanceContractError(issues);

	return {
		model: SEEDANCE_MODEL,
		content,
		...(taskHint ? { omni_reference_task_type: taskHint } : {}),
		resolution: mapResolution(spec.output.raster),
		ratio,
		duration,
		generate_audio: spec.output.generateAudio,
		watermark: spec.output.watermark,
		output_format: spec.output.container,
		return_last_frame: spec.output.returnLastFrame,
		service_tier: 'default',
		...(context.executionExpiresAfterSeconds === undefined
			? {}
			: { execution_expires_after: context.executionExpiresAfterSeconds }),
		...(context.priority === undefined ? {} : { priority: context.priority }),
		safety_identifier: context.safetyIdentifier
	};
}

function requiredString(value: unknown, field: string, issues: string[]): string | undefined {
	if (typeof value !== 'string' || value.length === 0) {
		issues.push(`${field} must be a non-empty string`);
		return undefined;
	}
	return value;
}

function requiredInteger(value: unknown, field: string, issues: string[]): number | undefined {
	if (typeof value !== 'number' || !Number.isInteger(value)) {
		issues.push(`${field} must be an integer`);
		return undefined;
	}
	return value;
}

export function parseSeedanceCreateResponse(input: unknown): SeedanceCreateResponse {
	if (!isRecord(input)) throw new SeedanceContractError('create response must be an object');
	const issues: string[] = [];
	const id = requiredString(input.id, 'id', issues);
	if (issues.length > 0 || !id) throw new SeedanceContractError(issues);
	return { id };
}

const JOB_STATUSES = new Set<SeedanceJobStatus>([
	'queued',
	'running',
	'cancelled',
	'succeeded',
	'failed',
	'expired'
]);

export function parseSeedanceJobResponse(input: unknown): SeedanceJobResponse {
	if (!isRecord(input)) throw new SeedanceContractError('job response must be an object');

	const issues: string[] = [];
	const id = requiredString(input.id, 'id', issues);
	const model = requiredString(input.model, 'model', issues);
	const statusValue = requiredString(input.status, 'status', issues);
	const createdAt = requiredInteger(input.created_at, 'created_at', issues);
	const updatedAt = requiredInteger(input.updated_at, 'updated_at', issues);

	if (statusValue && !JOB_STATUSES.has(statusValue as SeedanceJobStatus)) {
		issues.push(`unsupported task status: ${statusValue}`);
	}

	let content: SeedanceJobResponse['content'];
	if (input.content !== undefined) {
		if (!isRecord(input.content)) {
			issues.push('content must be an object');
		} else {
			content = {
				...(typeof input.content.video_url === 'string'
					? { video_url: input.content.video_url }
					: {}),
				...(typeof input.content.last_frame_url === 'string'
					? { last_frame_url: input.content.last_frame_url }
					: {})
			};
		}
	}

	let error: SeedanceJobResponse['error'];
	if (input.error === null) {
		error = null;
	} else if (input.error !== undefined) {
		if (!isRecord(input.error)) {
			issues.push('error must be an object or null');
		} else {
			const code = requiredString(input.error.code, 'error.code', issues);
			const message = requiredString(input.error.message, 'error.message', issues);
			if (code && message) error = { code, message };
		}
	}

	let usage: SeedanceJobResponse['usage'];
	if (input.usage !== undefined) {
		if (!isRecord(input.usage)) {
			issues.push('usage must be an object');
		} else {
			const completionTokens = requiredInteger(
				input.usage.completion_tokens,
				'usage.completion_tokens',
				issues
			);
			const totalTokens = requiredInteger(input.usage.total_tokens, 'usage.total_tokens', issues);
			if (completionTokens !== undefined && totalTokens !== undefined) {
				usage = {
					completion_tokens: completionTokens,
					total_tokens: totalTokens
				};
			}
		}
	}

	if (statusValue === 'succeeded') {
		if (!content?.video_url) issues.push('succeeded task must include content.video_url');
		if (!usage) issues.push('succeeded task must include usage evidence');
		if (usage && usage.total_tokens !== usage.completion_tokens) {
			issues.push('video usage total_tokens must equal completion_tokens');
		}
	}
	if (statusValue === 'failed' && !error) {
		issues.push('failed task must include error evidence');
	}

	if (
		issues.length > 0 ||
		!id ||
		!model ||
		!statusValue ||
		createdAt === undefined ||
		updatedAt === undefined
	) {
		throw new SeedanceContractError(issues);
	}

	const optionalNumber = (value: unknown): number | undefined =>
		typeof value === 'number' && Number.isFinite(value) ? value : undefined;
	const optionalString = (value: unknown): string | undefined =>
		typeof value === 'string' ? value : undefined;
	const optionalBoolean = (value: unknown): boolean | undefined =>
		typeof value === 'boolean' ? value : undefined;

	const outputFormat =
		input.output_format === 'mp4' || input.output_format === 'mov'
			? input.output_format
			: undefined;

	return {
		id,
		model,
		status: statusValue as SeedanceJobStatus,
		...(content ? { content } : {}),
		...(error !== undefined ? { error } : {}),
		...(usage ? { usage } : {}),
		created_at: createdAt,
		updated_at: updatedAt,
		...(optionalNumber(input.execution_expires_after) === undefined
			? {}
			: { execution_expires_after: optionalNumber(input.execution_expires_after) }),
		...(optionalNumber(input.duration) === undefined
			? {}
			: { duration: optionalNumber(input.duration) }),
		...(optionalNumber(input.frames) === undefined ? {} : { frames: optionalNumber(input.frames) }),
		...(optionalNumber(input.framespersecond) === undefined
			? {}
			: { framespersecond: optionalNumber(input.framespersecond) }),
		...(optionalBoolean(input.generate_audio) === undefined
			? {}
			: { generate_audio: optionalBoolean(input.generate_audio) }),
		...(outputFormat ? { output_format: outputFormat } : {}),
		...(optionalNumber(input.priority) === undefined
			? {}
			: { priority: optionalNumber(input.priority) }),
		...(optionalString(input.ratio) ? { ratio: optionalString(input.ratio) } : {}),
		...(optionalString(input.resolution) ? { resolution: optionalString(input.resolution) } : {}),
		...(optionalString(input.safety_identifier)
			? { safety_identifier: optionalString(input.safety_identifier) }
			: {}),
		...(optionalString(input.service_tier)
			? { service_tier: optionalString(input.service_tier) }
			: {})
	};
}
