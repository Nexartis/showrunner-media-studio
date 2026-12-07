// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { DjMixImportedAsset } from '../server/dj-mix-import.ts';

export interface ComfyStoryBinding {
	schema: 'aimvs-dj-mix-story-binding/v1';
	compiledSha256: string;
	planContentSha256?: string;
	sourceSha256: string;
	beatId: string;
	trackId: string;
	audioStartSeconds: number;
	audioEndSeconds: number;
	startFrame: number;
	endFrame: number;
	outputFps: number;
	generatedDurationSeconds: number;
	trimDurationSeconds: number;
	prompt: string;
	continuityMode: 'independent' | 'continue' | 'bridge';
	parentBeatId?: string;
}
export interface ComfySettings {
	frames: number;
	fps: number;
	width: number;
	height: number;
}
export interface ComfyWorkflowView {
	id: string;
	label: string;
	version: string;
	workflowSha256: string;
	modelId: string;
	kind: 'evolving_diffusion' | 'image_to_video';
	status: 'unverified' | 'requirements_missing' | 'ready';
	reason: string;
	seedRequired: true;
	endSeedRequired?: boolean;
	settings: ComfySettings;
	limits: {
		maxFrames: number;
		minFrames: number;
		width: number;
		height: number;
		fps: number;
		dimensionMultiple?: number;
		frameMultiple?: number;
		frameOffset?: number;
		fpsOptions?: number[];
	};
	requirements: { nodeClasses: string[]; models: string[] };
	cost: { kind: 'unquoted_compute'; currency: 'USD'; message: string };
	provenance: { url: string; revision: string; note: string };
}
export interface ComfyWorkflowCatalog {
	ok: true;
	runtime: {
		configured: boolean;
		kind: 'cloud' | 'deployment' | 'local_proxy' | null;
		reachable: boolean;
		reason: string;
	};
	workflows: ComfyWorkflowView[];
}
export interface ComfyCompileInput extends ComfySettings {
	projectId: string;
	revision: number;
	trackId: string;
	workflowId: string;
	workflowVersion: string;
	workflowSha256: string;
	seed: DjMixImportedAsset;
	endSeed?: DjMixImportedAsset;
	context?: { storyBinding?: ComfyStoryBinding };
	resolvedRecipe: {
		prompt: string;
		negativePrompt?: string;
		bindings?: Record<string, unknown>;
		[key: string]: unknown;
	};
	promptSchedule?: Array<{ seconds: number; prompt: string }>;
	seedNumber?: number;
}
export interface CompiledComfyJob extends ComfySettings {
	context?: { storyBinding?: ComfyStoryBinding };
	id: string;
	digest: string;
	prompt: string;
	negativePrompt: string;
	workflowId: string;
	workflowVersion: string;
	workflowSha256: string;
	projectId: string;
	revision: number;
	trackId: string;
	seedAssetId: string;
	seedSha256: string;
	endSeedAssetId?: string;
	endSeedSha256?: string;
	promptSchedule: string;
	cost: { kind: 'unquoted_compute'; currency: 'USD'; message: string };
}
export interface ComfyJob {
	context?: { storyBinding?: ComfyStoryBinding };
	id: string;
	operationId: string;
	projectId: string;
	revision: number;
	trackId: string;
	compiledDigest: string;
	providerJobId?: string;
	status:
		| 'submitting'
		| 'unknown'
		| 'queued'
		| 'running'
		| 'canceling'
		| 'canceled'
		| 'failed'
		| 'expired'
		| 'ready_for_review';
	asset?: DjMixImportedAsset;
	error?: string;
	progress?: number;
	cost: { kind: 'unquoted_compute'; currency: 'USD'; message: string };
}
