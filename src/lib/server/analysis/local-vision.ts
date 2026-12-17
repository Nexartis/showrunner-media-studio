// SPDX-License-Identifier: MIT
import { resolve } from 'node:path';

/**
 * Local-first vision safety scorer.
 *
 * The model runs ON THIS MACHINE through transformers.js (ONNX Runtime). No
 * frame ever leaves the desk. The classifier is loaded lazily, once per
 * process, and a pinned revision keeps a model swap from silently changing a
 * verdict.
 *
 * Local coverage is sexual-content NSFW only. Gore is NOT modelled by this
 * model; every clear verdict says so in `reasons` and the hosted fallback (or
 * a curator) covers that axis. Claiming local gore coverage would be a lie.
 */

export const LOCAL_VISION_PROVIDER = 'local-vit-nsfw';
export const LOCAL_VISION_MODEL_ID = 'onnx-community/nsfw_image_detection-ONNX';
export const LOCAL_VISION_MODEL_REVISION = '1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5';
export const SAFETY_MODEL_DIR_ENV = 'MEDIA_STUDIO_SAFETY_MODEL_DIR';
export const SAFETY_ALLOW_DOWNLOAD_ENV = 'MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD';
export const DEFAULT_SAFETY_MODEL_DIR = '.media-studio/models';

export interface ImageClassifierLabel {
	label: string;
	score: number;
}

export type ImageClassifier = (input: string) => Promise<ImageClassifierLabel[]>;

export interface LocalVisionOptions {
	modelId?: string;
	modelRevision?: string;
	modelDir?: string;
	/** Default false: a missing local model refuses instead of downloading. */
	allowDownload?: boolean;
	/** Test seam: supply the loaded classifier instead of transformers.js. */
	loadClassifier?: () => Promise<ImageClassifier>;
}

export interface LocalVisionFrameScore {
	frame: string;
	nsfwScore: number;
	label: string;
}

export interface LocalVisionResult {
	provider: typeof LOCAL_VISION_PROVIDER;
	modelId: string;
	modelRevision: string;
	scores: LocalVisionFrameScore[];
	maxNsfwScore: number;
}

export type LocalVisionScorer = (frames: readonly string[]) => Promise<LocalVisionResult>;

export class LocalVisionError extends Error {
	readonly code:
		| 'analysis_classifier_unavailable'
		| 'analysis_classifier_inference_failed';

	constructor(code: LocalVisionError['code'], message: string) {
		super(`${message} (${code})`);
		this.name = 'LocalVisionError';
		this.code = code;
	}
}

function resolveModelDir(options: LocalVisionOptions): string {
	const configured = options.modelDir?.trim();
	return configured && configured.length > 0
		? resolve(configured)
		: resolve(process.cwd(), DEFAULT_SAFETY_MODEL_DIR);
}

async function loadFromTransformers(
	options: LocalVisionOptions,
	modelId: string,
	modelRevision: string,
	modelDir: string,
	allowDownload: boolean
): Promise<ImageClassifier> {
	// Loaded lazily so unit tests and non-analysis routes never pay the import
	// or the native binding cost.
	const module = await import('@huggingface/transformers');
	module.env.cacheDir = modelDir;
	module.env.localModelPath = modelDir;
	module.env.allowRemoteModels = allowDownload;
	// Pipeline auto-discovery can miss preprocessor_config.json in a pinned
	// offline cache. Request both required components with the same revision.
	const pretrained = {
		revision: modelRevision,
		dtype: 'q8' as const,
		cache_dir: modelDir,
		local_files_only: !allowDownload
	};
	const [model, processor] = await Promise.all([
		module.AutoModelForImageClassification.from_pretrained(modelId, pretrained),
		module.AutoProcessor.from_pretrained(modelId, pretrained)
	]);
	const pipe = new module.ImageClassificationPipeline({ task: 'image-classification', model, processor });
	return async (input: string) => {
		const output = await pipe(input, { top_k: 8 });
		const list = Array.isArray(output) ? output : [output];
		return list.flat().map((entry) => {
			const value = entry as { label?: unknown; score?: unknown };
			if (typeof value.label !== 'string' || typeof value.score !== 'number')
				throw new Error('analysis_classifier_inference_failed');
			return { label: value.label, score: value.score };
		});
	};
}

function nsfwScoreOf(labels: readonly ImageClassifierLabel[]): number {
	let best: number | undefined;
	for (const label of labels) {
		const normalized = label.label.trim().toLowerCase();
		if (normalized === 'nsfw' || normalized === 'porn' || normalized === 'sexy' || normalized === 'hentai') {
			if (!Number.isFinite(label.score) || label.score < 0 || label.score > 1) {
				throw new LocalVisionError('analysis_classifier_inference_failed', 'Invalid local safety probability.');
			}
			best = Math.max(best ?? 0, label.score);
		}
	}
	if (best === undefined) {
		throw new LocalVisionError('analysis_classifier_inference_failed', 'Local safety model returned no recognized risk score.');
	}
	return best;
}

/**
 * One loaded model per process, keyed by model+revision+directory. Every
 * request-scoped classifier shares it, so a curation page does not pay a 4 s
 * model load per scan.
 */
const CLASSIFIER_CACHE = new Map<string, Promise<ImageClassifier>>();

/** One lazy scorer per process; frames share the loaded model. */
export function createLocalVisionScorer(options: LocalVisionOptions = {}): LocalVisionScorer {
	const modelId = options.modelId ?? LOCAL_VISION_MODEL_ID;
	const modelRevision = options.modelRevision ?? LOCAL_VISION_MODEL_REVISION;
	const modelDir = resolveModelDir(options);
	const allowDownload = options.allowDownload === true;
	const cacheKey = options.loadClassifier
		? null
		: `${modelId}@${modelRevision}:${modelDir}:${allowDownload}`;

	const classifier = (): Promise<ImageClassifier> => {
		if (options.loadClassifier) return options.loadClassifier();
		const cached = cacheKey === null ? undefined : CLASSIFIER_CACHE.get(cacheKey);
		if (cached) return cached;
		const pending = loadFromTransformers(
			options,
			modelId,
			modelRevision,
			modelDir,
			allowDownload
		).catch((error: unknown) => {
			if (cacheKey !== null) CLASSIFIER_CACHE.delete(cacheKey);
			throw new LocalVisionError(
				'analysis_classifier_unavailable',
				`The local safety model could not be loaded: ${
					error instanceof Error ? error.message : String(error)
				}`
			);
		});
		if (cacheKey !== null) CLASSIFIER_CACHE.set(cacheKey, pending);
		return pending;
	};

	return async (frames: readonly string[]): Promise<LocalVisionResult> => {
		if (!Array.isArray(frames) || frames.length === 0)
			throw new Error('analysis_frames_empty');
		if (!frames.every((frame) => typeof frame === 'string' && frame.trim().length > 0))
			throw new Error('analysis_frames_invalid');
		const run = await classifier();
		const scores: LocalVisionFrameScore[] = [];
		for (const frame of frames) {
			let labels: ImageClassifierLabel[];
			try {
				labels = await run(frame);
			} catch (error) {
				if (error instanceof LocalVisionError) throw error;
				throw new LocalVisionError(
					'analysis_classifier_inference_failed',
					`The local safety model failed on ${frame}: ${
						error instanceof Error ? error.message : String(error)
					}`
				);
			}
			const nsfwScore = nsfwScoreOf(labels);
			scores.push({
				frame,
				nsfwScore,
				label: nsfwScore > 0 ? 'nsfw' : 'normal'
			});
		}
		return {
			provider: LOCAL_VISION_PROVIDER,
			modelId,
			modelRevision,
			scores,
			maxNsfwScore: Math.max(0, ...scores.map((score) => score.nsfwScore))
		};
	};
}
