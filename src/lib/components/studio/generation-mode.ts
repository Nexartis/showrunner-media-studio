// SPDX-License-Identifier: MIT
import type { StudioDraft } from '$lib/local';
import type { CloudGenerationSubmission } from '$lib/server/generation/cloud-admission';
import type { GenerationState } from '$lib/server/generation';
import { composeStudioPrompt, parseApproximatePromptStagePlan } from './prompt-composer';
import {
	canonicalFinishingSnapshot,
	createDefaultFinishingProfile,
	normalizeFinishingProfile,
	type FinishingProfile
} from '$lib/finishing';

export type StudioGenerationMode = 'fixture' | 'live';

export function generationApprovalFingerprint(input: {
	mode: StudioGenerationMode | 'loading';
	prompt: string;
	durationSeconds: number;
	resolution: '1080p';
	aspectRatio: '16:9';
	approvedMaxUsd: number;
	creativeSnapshot?: unknown;
}): string {
	return JSON.stringify({
		mode: input.mode,
		prompt: input.prompt,
		durationSeconds: input.durationSeconds,
		resolution: input.resolution,
		aspectRatio: input.aspectRatio,
		approvedMaxUsd: input.mode === 'live' ? input.approvedMaxUsd : 0,
		creativeSnapshot: canonicalize(input.creativeSnapshot ?? null)
	});
}

export interface StudioGenerationJob {
	id: string;
	status: GenerationState;
	durationSeconds?: number;
	resolution?: '1080p';
	aspectRatio?: '16:9';
	estimatedCostUsd?: number;
	actualCostUsd?: number;
	credentialState?: string;
	recoveryNote?: string;
	progress?: number;
	etaSeconds?: number;
	reviewState?: 'not_started' | 'approved' | 'rejected';
	handoffState?: 'not_ready' | 'ready' | 'sending' | 'visible' | 'error';
	deliveryArtifact?: {
		id: string;
		sha256: string;
		byteLength: number;
		mediaType: 'video/mp4';
		mediaUrl: string;
		probe: {
			width: number;
			height: number;
			framesPerSecond: number;
			durationSeconds: number;
			loudnessLufs?: number;
			truePeakDbtp?: number;
			fastStart?: boolean;
		};
	};
	quality?: {
		status: 'passed' | 'failed';
		findings: readonly { code: string; severity: 'blocker' | 'warning'; message: string }[];
		qualityReportSha256: string;
		provenanceSha256: string;
		measuredAt: string;
	};
}

export interface GenerationAvailability {
	mode: StudioGenerationMode;
	credentialState: 'not_configured' | 'server_validated_at_execution';
	realSpendLocked: boolean;
	configurationState?: 'fixture' | 'ready' | 'misconfigured';
	spendCeilingUsd?: number;
	jobs: StudioGenerationJob[];
}

export interface FixtureGenerationSubmission {
	mode: 'fixture';
	projectId: string;
	briefRevision: number;
	prompt: string;
	output: {
		resolution: '1080p';
		aspectRatio: '16:9';
		durationSeconds: number;
	};
	finishing: FinishingProfile;
	referencesRightsComplete: boolean;
	spendApproval: { approved: true; amountUsd: 0; currency: 'USD' };
	simulate?: 'submission_unknown';
}

export type LiveGenerationSubmission = Omit<
	CloudGenerationSubmission,
	'referenceRights' | 'referencesRightsComplete'
> & {
	referenceRights: Array<
		Pick<
			NonNullable<StudioDraft['references'][number]['rights']>,
			keyof StudioDraft['references'][number]['rights']
		> & {
			assetId: string;
			projectId: string;
			sha256: string;
		}
	>;
	referencesRightsComplete: boolean;
};

function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalize);
	if (value === null || typeof value !== 'object') return value;
	return Object.fromEntries(
		Object.keys(value as Record<string, unknown>)
			.sort()
			.map((key) => [key, canonicalize((value as Record<string, unknown>)[key])])
	);
}

export async function draftRevisionSnapshotSha256(draft: StudioDraft): Promise<string> {
	const snapshot = new TextEncoder().encode(JSON.stringify(canonicalize(draft)));
	const digest = await crypto.subtle.digest('SHA-256', snapshot);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function buildGenerationSubmission(input: {
	mode: StudioGenerationMode;
	draft: StudioDraft;
	referencesRightsComplete: boolean;
	approvedMaxUsd: number;
	simulateUnknown?: boolean;
}): Promise<FixtureGenerationSubmission | LiveGenerationSubmission> {
	canonicalFinishingSnapshot(input.draft.finishing ?? createDefaultFinishingProfile());
	const parsedStagePlan = parseApproximatePromptStagePlan(input.draft.timingBeats);
	let exactPrompt = composeStudioPrompt({
		durationSeconds: input.draft.durationSeconds,
		subjectAction: input.draft.prompt,
		settingStyle: input.draft.settingStyle ?? '',
		camera: input.draft.cameraDirection ?? '',
		audio: input.draft.audioDirection ?? '',
		stagePlan: parsedStagePlan.stages,
		unparsedStageSegments: parsedStagePlan.unparsedSegments,
		consistencyExclusions: input.draft.negativeConstraints,
		advancedOverride: {
			enabled: input.draft.advancedPromptEnabled === true,
			prompt: input.draft.advancedPromptOverride ?? ''
		}
	}).prompt;
	const uploadedImages = input.draft.references.filter(
		(reference) =>
			reference.kind === 'image' &&
			Boolean(reference.assetId) &&
			Boolean(reference.sha256) &&
			Boolean(reference.mediaType) &&
			Boolean(reference.width) &&
			Boolean(reference.height) &&
			Boolean(reference.byteLength)
	);
	if (uploadedImages.length > 0) {
		exactPrompt += ` Reference roles: ${uploadedImages
			.map((reference) => `${reference.use ?? 'visual'} — ${reference.name}`)
			.join('; ')}.`;
	}
	if (input.mode === 'fixture') {
		const finishing = normalizeFinishingProfile(
			input.draft.finishing ?? createDefaultFinishingProfile()
		);
		return {
			mode: 'fixture',
			projectId: input.draft.id,
			briefRevision: input.draft.revision,
			prompt: exactPrompt,
			output: {
				resolution: input.draft.resolution,
				aspectRatio: input.draft.aspectRatio,
				durationSeconds: input.draft.durationSeconds
			},
			finishing,
			referencesRightsComplete: input.referencesRightsComplete,
			spendApproval: { approved: true, amountUsd: 0, currency: 'USD' },
			...(input.simulateUnknown ? { simulate: 'submission_unknown' as const } : {})
		};
	}

	const references = uploadedImages.map((reference) => {
		return {
			kind: 'image' as const,
			assetId: reference.assetId!,
			projectId: reference.projectId ?? input.draft.id,
			sha256: reference.sha256!
		};
	});
	const referenceRights = uploadedImages.map((reference) => ({
		assetId: reference.assetId!,
		projectId: reference.projectId ?? input.draft.id,
		sha256: reference.sha256!,
		...reference.rights
	}));

	return {
		mode: 'live',
		projectId: input.draft.id,
		briefRevision: input.draft.revision,
		revisionSnapshotSha256: await draftRevisionSnapshotSha256(input.draft),
		spec: {
			...(references.length > 0
				? { kind: 'reference-to-video' as const, intent: 'create' as const, references }
				: { kind: 'text-to-video' as const }),
			prompt: exactPrompt,
			output: {
				raster: 'full-hd-1080',
				aspectRatio: input.draft.aspectRatio,
				duration: input.draft.durationSeconds,
				container: 'mp4',
				generateAudio: true,
				watermark: false,
				returnLastFrame: false
			}
		},
		referenceRights,
		referencesRightsComplete: input.referencesRightsComplete,
		spendApproval: { approved: true, amountUsd: input.approvedMaxUsd, currency: 'USD' }
	};
}
