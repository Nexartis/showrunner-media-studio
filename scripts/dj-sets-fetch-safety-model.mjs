#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Provision the local DJ Sets safety model.
 *
 * The runtime is local-first: a missing model refuses (it never silently
 * downloads during a curation request). This script performs the one-time
 * download into the model cache, pinned to a revision.
 *
 *   node scripts/dj-sets-fetch-safety-model.mjs [--model-dir <dir>] [--check <frame.jpg>]
 *
 * Exit: 0 provisioned (and optionally classified), 1 failure, 2 usage.
 */
import { existsSync, statSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const MODEL_ID = 'onnx-community/nsfw_image_detection-ONNX';
const MODEL_REVISION = '1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5';
const DEFAULT_DIR = '.media-studio/models';

function usage(message) {
	if (message) console.error(message);
	console.error('usage: node scripts/dj-sets-fetch-safety-model.mjs [--model-dir <dir>] [--check <frame.jpg>]');
	process.exit(2);
}

const args = process.argv.slice(2);
let modelDir = DEFAULT_DIR;
let checkFrame;
for (let index = 0; index < args.length; index += 1) {
	const arg = args[index];
	if (arg === '--model-dir') {
		modelDir = args[index + 1];
		if (!modelDir) usage('--model-dir requires a value');
		index += 1;
	} else if (arg === '--check') {
		checkFrame = args[index + 1];
		if (!checkFrame) usage('--check requires a frame path');
		index += 1;
	} else usage(`unknown argument: ${arg}`);
}

const directory = resolve(modelDir);

try {
	const { pipeline, env } = await import('@huggingface/transformers');
	env.cacheDir = directory;
	env.localModelPath = directory;
	env.allowRemoteModels = true;
	const started = Date.now();
	const classifier = await pipeline('image-classification', MODEL_ID, {
		revision: MODEL_REVISION,
		dtype: 'q8'
	});
	const loadedMs = Date.now() - started;
	const modelPath = join(directory, MODEL_ID);
	let bytes = 0;
	const walk = (path) => {
		for (const entry of readdirSync(path, { withFileTypes: true })) {
			const child = join(path, entry.name);
			if (entry.isDirectory()) walk(child);
			else if (entry.isFile()) bytes += statSync(child).size;
		}
	};
	if (existsSync(modelPath)) walk(modelPath);

	let check;
	if (checkFrame) {
		if (!existsSync(checkFrame)) usage(`frame not found: ${checkFrame}`);
		const inferStarted = Date.now();
		check = {
			frame: checkFrame,
			labels: await classifier(checkFrame, { top_k: 8 }),
			inferenceMs: Date.now() - inferStarted
		};
	}

	console.log(
		JSON.stringify(
			{
				ok: true,
				modelId: MODEL_ID,
				revision: MODEL_REVISION,
				modelDir: directory,
				modelPath,
				bytes,
				loadedMs,
				...(check ? { check } : {})
			},
			null,
			2
		)
	);
} catch (error) {
	console.error(
		JSON.stringify({
			ok: false,
			error: 'safety_model_provision_failed',
			message: error instanceof Error ? error.message : String(error)
		})
	);
	process.exit(1);
}
