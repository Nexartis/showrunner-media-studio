// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Brand a batch of Showrunner source videos through an AIMVS finishing template
// (default: music-video), each with its own real title/creator credit, using the
// same product finishing path as the single-video CLI. Writes a JSON result
// manifest so a run is resumable and auditable.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { BRANDING_RENDER_VERSION } from '../src/lib/finishing/branding-version.ts';
import {
	brandVideo,
	brandedOutputPath,
	sha256File,
	titleFromFileName
} from './brand-showrunner-video.mjs';

const cwd = process.cwd();

function parseArgs(argv) {
	const args = {};
	for (let index = 0; index < argv.length; index += 1) {
		const token = argv[index];
		if (!token.startsWith('--')) continue;
		const key = token.slice(2);
		const next = argv[index + 1];
		if (next === undefined || next.startsWith('--')) {
			args[key] = 'true';
		} else {
			args[key] = next;
			index += 1;
		}
	}
	return args;
}

function nonEmpty(value) {
	return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function variantIdForSource(source) {
	return createHash('sha256').update(resolve(cwd, source)).digest('hex').slice(0, 8);
}

/**
 * Assign each entry a deterministic output target. Entries whose basename+preset
 * would resolve to the same path are given a stable source-derived variant id so
 * they never overwrite one another; the id is deterministic, so resumable re-runs
 * still find the same artifact.
 */
function planOutputs(entries, outDir, presetOverride) {
	const claimed = new Set();
	const plans = new Map();
	for (const [index, entry] of entries.entries()) {
		if (!entry?.source) continue;
		const presetId = presetOverride ?? entry.preset;
		let variantId;
		let target = brandedOutputPath({ source: entry.source, outDir, presetId, variantId });
		if (claimed.has(target)) {
			variantId = variantIdForSource(entry.source);
			target = brandedOutputPath({ source: entry.source, outDir, presetId, variantId });
			let salt = 0;
			while (claimed.has(target)) {
				salt += 1;
				variantId = `${variantIdForSource(entry.source)}-${salt}`;
				target = brandedOutputPath({ source: entry.source, outDir, presetId, variantId });
			}
		}
		claimed.add(target);
		plans.set(index, { target, variantId });
	}
	return plans;
}

// Never accept files on existence alone. The report is produced after clock
// verification. Bind it to the exact batch and re-hash the bytes on resume.
function loadPriorResults(path, batchKey, targets) {
	const records = new Map();
	if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return records;
	try {
		const prior = JSON.parse(readFileSync(path, 'utf8'));
		if (
			prior.renderVersion !== BRANDING_RENDER_VERSION ||
			prior.batchKey !== batchKey ||
			!Array.isArray(prior.results)
		)
			return records;
		// Unvisited receipts are candidates only. Check them again exactly like
		// completed entries before counting them or adding them to results.
		if (prior.pending !== undefined && !Array.isArray(prior.pending)) return records;
		for (const record of [...(prior.pending ?? []), ...prior.results]) {
			if (
				(record?.status === 'branded' || record?.status === 'already_branded') &&
				targets.has(record.outputFile)
			)
				records.set(record.outputFile, record);
		}
	} catch {
		// A malformed receipt cannot authorize reuse or replacement.
	}
	return records;
}

const args = parseArgs(process.argv.slice(2));
if (!args.manifest) {
	console.error(
		'usage: tsx scripts/brand-showrunner-batch.mjs --manifest <entries.json> [--out <dir>] [--preset music-video] [--platform IG] [--handle @aimvshow] [--results <file>] [--force]'
	);
	process.exit(2);
}

const force = args.force === 'true';

const manifestPath = resolve(cwd, args.manifest);
const manifest = readFileSync(manifestPath, 'utf8');
const entries = JSON.parse(manifest);
if (!Array.isArray(entries)) throw new Error('manifest_must_be_array');

const outDir = resolve(cwd, args.out ?? '.media-studio/branded');
const resultsPath = resolve(
	cwd,
	args.results ?? `${manifestPath.replace(/\.json$/u, '')}.results.json`
);

// Studio can exit before this detached worker. Only the worker records its own
// observed exit. A hard stop leaves no proof and must never imply completion.
let lastResults = null;
let finished = false;
if (/^[a-f0-9]{64}$/.test(args['studio-run'] ?? '')) {
	const receipt = join(dirname(manifestPath), 'worker-exit.json');
	process.once('exit', (exitCode) => {
		const temp = `${receipt}.${randomUUID()}.tmp`;
		const evidence = {
			run: args['studio-run'],
			manifestSha256: createHash('sha256').update(manifest).digest('hex'),
			resultsSha256: lastResults && createHash('sha256').update(lastResults).digest('hex'),
			finished,
			exitCode,
			completedAt: new Date().toISOString()
		};
		writeFileSync(temp, JSON.stringify(evidence), { mode: 0o600, flag: 'wx' });
		renameSync(temp, receipt);
	});
}

const outputPlans = planOutputs(entries, outDir, args.preset);
// Studio already snapshots its selected watermark and font into renderKey.
// Also bind CLI overrides and assets when running outside Studio.
const batchKey = createHash('sha256')
	.update(
		JSON.stringify({
			manifest,
			preset: args.preset,
			platform: args.platform,
			handle: args.handle,
			...(!args['studio-run']
				? {
						logo: process.env.SHOWRUNNER_WATERMARK_LOGO_PATH?.trim()
							? sha256File(process.env.SHOWRUNNER_WATERMARK_LOGO_PATH.trim())
							: null,
						font: process.env.SHOWRUNNER_BRANDING_FONT_PATH?.trim()
							? sha256File(process.env.SHOWRUNNER_BRANDING_FONT_PATH.trim())
							: null
					}
				: {})
		})
	)
	.digest('hex');
const priorByOutput = loadPriorResults(
	resultsPath,
	batchKey,
	new Set([...outputPlans.values()].map((plan) => plan.target))
);

const results = [];
let ok = 0;
let failed = 0;
let resumed = 0;
const startedAt = new Date().toISOString();

function writeResults() {
	const temp = `${resultsPath}.${process.pid}.tmp`;
	const payload = JSON.stringify(
		{
			renderVersion: BRANDING_RENDER_VERSION,
			batchKey,
			startedAt,
			updatedAt: new Date().toISOString(),
			ok,
			failed,
			pending: [...priorByOutput.values()],
			results
		},
		null,
		2
	);
	writeFileSync(temp, payload);
	renameSync(temp, resultsPath);
	lastResults = payload;
}

for (const [index, entry] of entries.entries()) {
	const label = `[${index + 1}/${entries.length}]`;
	const plan = outputPlans.get(index);
	const prior = priorByOutput.get(plan?.target);
	// Each atomic progress write keeps all receipts beyond this entry so
	// another interruption during replay cannot strand later output files.
	priorByOutput.delete(plan?.target);

	if (!entry.source || !existsSync(resolve(cwd, entry.source))) {
		failed += 1;
		results.push({ ...entry, status: 'skipped', reason: 'source_not_found' });
		console.error(`${label} SKIP ${entry.title ?? entry.source} (source_not_found)`);
		writeResults();
		continue;
	}

	try {
		const source = resolve(cwd, entry.source);
		const sourceSha256 = sha256File(source);
		if (entry.sourceSha256 !== undefined && entry.sourceSha256 !== sourceSha256)
			throw new Error('branding_source_changed');
		const file = lstatSync(plan.target, { throwIfNoEntry: false });
		if (!force && file) {
			if (
				!file.isFile() ||
				file.size === 0 ||
				!prior ||
				prior.source !== entry.source ||
				prior.sourceSha256 !== sourceSha256 ||
				prior.renderKey !== entry.renderKey ||
				!Number.isFinite(prior.durationSeconds) ||
				prior.durationSeconds <= 0 ||
				sha256File(plan.target) !== prior.sha256
			)
				throw new Error(
					'branding_resume_unverified: keep the existing file and use a new output directory'
				);
			ok += 1;
			resumed += 1;
			results.push({ ...prior, status: 'already_branded', resumed: true });
			console.log(`${label} = ${prior.outputFile.split('/').pop()} (resumed)`);
			writeResults();
			continue;
		}
		const result = brandVideo({
			source: entry.source,
			outDir,
			presetId: args.preset ?? entry.preset,
			variantId: plan.variantId,
			encoder: entry.encoder,
			attribution: {
				title: nonEmpty(entry.title) ?? titleFromFileName(entry.source),
				creator: nonEmpty(entry.creator) ?? 'Unknown Creator',
				platform: args.platform ?? entry.platform ?? 'X',
				handles: entry.handles !== undefined ? entry.handles : (args.handle ?? '')
			}
		});
		ok += 1;
		results.push({ ...entry, sourceSha256, status: 'branded', ...result });
		console.log(
			`${label} ✓ ${result.outputFile.split('/').pop()} (${result.durationSeconds.toFixed(1)}s)`
		);
	} catch (error) {
		failed += 1;
		results.push({ ...entry, status: 'failed', reason: String(error?.message ?? error) });
		console.error(`${label} ✗ ${entry.title ?? entry.source}: ${error?.message ?? error}`);
	}
	writeResults();
}

// Always emit a final manifest, even for an empty input.
writeResults();

console.log(
	`\nbranded ${ok}/${entries.length} (${resumed} resumed), failed ${failed} → ${resultsPath}`
);
if (failed > 0) process.exitCode = 1;
finished = true;
