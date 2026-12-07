// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { analysisRecordSchema, type AnalysisRecord } from './contracts.ts';
import { analyzeSafety, type SafetyClassifier } from './safety.ts';
import {
	detectBlackFrames,
	extractPoster,
	probeTechnical,
	type CommandRunner
} from './technical.ts';
import { readAnalysisRecord, writeAnalysisRecord } from './record-store.ts';

/**
 * The per-clip analysis pass: technical integrity plus a contextual safety
 * verdict, stored as ONE durable record keyed by content digest.
 *
 * Frames are extracted once per digest (25% / 50% / 75% of the clip) and kept
 * as evidence. The safety classifier sees real frames, never metadata.
 */

export const DEFAULT_ANALYSIS_FRAME_COUNT = 3;

export interface AnalyzeClipOptions {
	path: string;
	sha256: string;
	classifier: SafetyClassifier;
	artifactRoot: string;
	frameCount?: number;
	run?: CommandRunner;
	blackFrames?: boolean;
	now?: () => Date;
}

function framePaths(artifactRoot: string, sha256: string, count: number): string[] {
	return Array.from(
		{ length: count },
		(_, index) => join(artifactRoot, 'analysis', 'frames', sha256, `frame-${index + 1}.jpg`)
	);
}

function frameTimes(durationSeconds: number, count: number): number[] {
	if (!(durationSeconds > 0)) return Array.from({ length: count }, () => 0);
	const end = Math.max(0, durationSeconds - 0.05);
	return Array.from({ length: count }, (_, index) =>
		Math.min(end, (durationSeconds * (index + 1)) / (count + 1))
	);
}

function hasNonEmptyFile(filePath: string): boolean {
	try {
		return existsSync(filePath) && statSync(filePath).size > 0;
	} catch {
		return false;
	}
}

async function ensureFrames(options: {
	path: string;
	sha256: string;
	artifactRoot: string;
	durationSeconds: number;
	count: number;
	run?: CommandRunner;
}): Promise<string[]> {
	const paths = framePaths(options.artifactRoot, options.sha256, options.count);
	const directory = join(options.artifactRoot, 'analysis', 'frames', options.sha256);
	const complete =
		existsSync(directory) &&
		paths.every((path) => hasNonEmptyFile(path)) &&
		readdirSync(directory).length >= options.count;
	if (complete) return paths;
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const times = frameTimes(options.durationSeconds, options.count);
	for (let index = 0; index < paths.length; index += 1) {
		if (hasNonEmptyFile(paths[index])) continue;
		const tmpPath = `${paths[index]}.${process.pid}.tmp.jpg`;
		try {
			await extractPoster(options.path, times[index], tmpPath, {
				...(options.run === undefined ? {} : { run: options.run })
			});
			if (!hasNonEmptyFile(tmpPath)) {
				throw new Error('analysis_frame_empty');
			}
			renameSync(tmpPath, paths[index]);
		} catch (err) {
			rmSync(tmpPath, { force: true });
			throw err;
		}
	}
	return paths;
}

/**
 * Analyze one clip and persist the record. Any failure is loud and classified
 * by the owning probe/classifier; nothing is ever coerced to `clear`.
 */
export async function analyzeClip(options: AnalyzeClipOptions): Promise<AnalysisRecord> {
	if (typeof options.path !== 'string' || !options.path.trim())
		throw new Error('analysis_clip_path_invalid');
	if (!/^[a-f0-9]{64}$/u.test(options.sha256)) throw new Error('analysis_clip_sha_invalid');
	if (!options.classifier || typeof options.classifier.classify !== 'function')
		throw new Error('analysis_classifier_missing');
	const count = options.frameCount ?? DEFAULT_ANALYSIS_FRAME_COUNT;
	if (!Number.isInteger(count) || count < 1 || count > 12)
		throw new Error('analysis_frame_count_invalid');

	const technical = await probeTechnical(options.path, {
		...(options.run === undefined ? {} : { run: options.run })
	});
	// Full-file black detection decodes the whole clip; it is opt-in so a
	// curation scan never blocks on minutes of decode per item.
	const blackFrames =
		options.blackFrames === true
			? await detectBlackFrames(options.path, {
					...(options.run === undefined ? {} : { run: options.run })
				})
			: undefined;
	const frames = await ensureFrames({
		path: options.path,
		sha256: options.sha256,
		artifactRoot: options.artifactRoot,
		durationSeconds: technical.durationSeconds,
		count,
		...(options.run === undefined ? {} : { run: options.run })
	});
	const safety = await analyzeSafety(frames, { classifier: options.classifier });
	const record = analysisRecordSchema.parse({
		sha256: options.sha256,
		path: options.path,
		technical: {
			...technical,
			...(blackFrames === undefined ? {} : { blackFrames })
		},
		safety,
		analyzedAt: (options.now?.() ?? new Date()).toISOString()
	});
	await writeAnalysisRecord(options.artifactRoot, record);
	return record;
}

/**
 * Reuse rule used by intake/curation: a record for this content digest is the
 * verdict, unless the caller explicitly asked for a fresh pass.
 */
export async function readOrAnalyzeClip(
	options: AnalyzeClipOptions & { refresh?: boolean }
): Promise<{ record: AnalysisRecord; cached: boolean }> {
	if (!options.refresh) {
		const cached = await readAnalysisRecord(options.artifactRoot, options.sha256);
		if (cached) return { record: cached, cached: true };
	}
	return { record: await analyzeClip(options), cached: false };
}
