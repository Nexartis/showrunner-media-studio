// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Local-first Tier 1 media toolbox engine contracts (Vulkan/GGML/ONNX/Blender/WebGL2)
// and Aethrmusik paid-generation lifecycle contracts shared across App 2 and future apps.

export type LocalEngineId =
	| 'sa3-music'
	| 'sa3-sfx'
	| 'kokoro-tts'
	| 'z-image-turbo'
	| 'wan21-video'
	| 'h3-video'
	| 'h3-image'
	| 'blender-3d'
	| 'motion-stage';

export type LocalEngineModality = 'audio-music' | 'audio-sfx' | 'audio-voice' | 'image' | 'video';

export type LocalEngineRuntime =
	| 'ggml-vulkan'
	| 'ncnn-vulkan'
	| 'onnx-cpu'
	| 'blender-cycles'
	| 'chromium-webgl2';

export interface LocalEngineProbe {
	id: LocalEngineId;
	label: string;
	modality: LocalEngineModality;
	runtime: LocalEngineRuntime;
	ready: boolean;
	binaryPresent: boolean;
	weightsPresent: boolean;
	binaryPath?: string;
	weightsPath?: string;
	detail: string;
	marginalCostUsd: 0;
}

export interface LocalToolboxStatusSnapshot {
	checkedAt: string;
	readyCount: number;
	totalCount: number;
	engines: LocalEngineProbe[];
}

export type AethrJobStage =
	| 'quoted'
	| 'approved'
	| 'submitting'
	| 'submitted'
	| 'uncertain'
	| 'polling'
	| 'downloaded'
	| 'ingested'
	| 'failed';

export interface AethrGenerationJobRecord {
	operationId: string;
	artistIdentity: string;
	prompt: string;
	quoteUsd: number;
	approvedSpendUsd: number;
	stage: AethrJobStage;
	remoteJobId?: string;
	requestedSettings: Record<string, unknown>;
	measuredSettings?: Record<string, unknown>;
	outputPath?: string;
	outputSha256?: string;
	ingestedTrackId?: string;
	createdAt: string;
	updatedAt: string;
	error?: string;
}

const VALID_AETHR_TRANSITIONS: Record<AethrJobStage, ReadonlyArray<AethrJobStage>> = {
	quoted: ['approved', 'failed'],
	approved: ['submitting', 'failed'],
	submitting: ['submitted', 'uncertain', 'failed'],
	uncertain: ['submitted', 'polling', 'failed'],
	submitted: ['polling', 'downloaded', 'failed'],
	polling: ['polling', 'downloaded', 'failed'],
	downloaded: ['ingested', 'failed'],
	ingested: [],
	failed: ['approved']
};

export function canTransitionAethrJob(from: AethrJobStage, to: AethrJobStage): boolean {
	return VALID_AETHR_TRANSITIONS[from].includes(to);
}

/**
 * Enforces crash-safe, single-charge Aethr generation lifecycle invariants:
 * - Never submits without approved spend >= quoteUsd.
 * - Never re-submits an uncertain or already-submitted operationId (must reconcile first).
 * - Never double-imports an already-ingested outputSha256.
 */
export function transitionAethrJob(
	record: AethrGenerationJobRecord,
	nextStage: AethrJobStage,
	patch: Partial<
		Pick<
			AethrGenerationJobRecord,
			'remoteJobId' | 'measuredSettings' | 'outputPath' | 'outputSha256' | 'ingestedTrackId' | 'error'
		>
	> = {},
	now = new Date()
): AethrGenerationJobRecord {
	if (!canTransitionAethrJob(record.stage, nextStage)) {
		throw new Error(`Invalid Aethr job transition: ${record.stage} -> ${nextStage}`);
	}
	if (nextStage === 'submitting') {
		if (record.approvedSpendUsd < record.quoteUsd) {
			throw new Error(
				`Approved spend ($${record.approvedSpendUsd}) is below quoted cost ($${record.quoteUsd})`
			);
		}
		if (record.remoteJobId) {
			throw new Error(
				`Operation ${record.operationId} already bound to remoteJobId=${record.remoteJobId}; reconcile instead of re-submitting`
			);
		}
	}
	if (nextStage === 'downloaded' && (!patch.outputPath || !patch.outputSha256)) {
		throw new Error('Downloaded Aethr job requires both outputPath and outputSha256');
	}
	if (nextStage === 'ingested' && !record.outputSha256 && !patch.outputSha256) {
		throw new Error('Cannot ingest Aethr output without verified outputSha256');
	}
	return {
		...record,
		...patch,
		stage: nextStage,
		updatedAt: now.toISOString()
	};
}
