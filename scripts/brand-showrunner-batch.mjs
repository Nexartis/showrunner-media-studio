// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Brand a batch of Showrunner source videos through an AIMVS finishing template
// (default: music-video), each with its own real title/creator credit, using the
// same product finishing path as the single-video CLI. Writes a JSON result
// manifest so a run is resumable and auditable.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { brandVideo, brandedOutputPath, titleFromFileName } from './brand-showrunner-video.mjs';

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

/** Prior successful records keyed by resolved source, so an interrupted batch resumes. */
function loadPriorResults(resultsPath, force) {
	const priorBySource = new Map();
	if (force || !existsSync(resultsPath)) return priorBySource;
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(resultsPath, 'utf8'));
	} catch (error) {
		console.error(
			`warning: could not read prior results ${resultsPath}: ${error?.message ?? error}`
		);
		return priorBySource;
	}
	const priorResults = Array.isArray(parsed) ? parsed : parsed?.results;
	if (!Array.isArray(priorResults)) return priorBySource;
	for (const record of priorResults) {
		if (!record || typeof record !== 'object' || !record.source) continue;
		if (record.status !== 'branded' && record.status !== 'already_branded') continue;
		if (!record.outputFile || !existsSync(record.outputFile)) continue;
		priorBySource.set(resolve(cwd, record.source), record);
	}
	return priorBySource;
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
const priorBySource = loadPriorResults(resultsPath, force);

const results = [];
let ok = 0;
let failed = 0;
let resumed = 0;
const startedAt = new Date().toISOString();

function writeResults() {
	const temp = `${resultsPath}.${process.pid}.tmp`;
	const payload = JSON.stringify(
		{ startedAt, updatedAt: new Date().toISOString(), ok, failed, results },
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

	const prior = entry.source ? priorBySource.get(resolve(cwd, entry.source)) : undefined;
	if (prior) {
		ok += 1;
		resumed += 1;
		results.push({ ...prior, status: 'already_branded', resumed: true });
		console.log(`${label} = ${prior.outputFile.split('/').pop()} (resumed)`);
		writeResults();
		continue;
	}

	if (!entry.source || !existsSync(resolve(cwd, entry.source))) {
		failed += 1;
		results.push({ ...entry, status: 'skipped', reason: 'source_not_found' });
		console.error(`${label} SKIP ${entry.title ?? entry.source} (source_not_found)`);
		writeResults();
		continue;
	}

	const existing = plan.target;
	if (!force && existsSync(existing)) {
		ok += 1;
		results.push({ ...entry, status: 'already_branded', outputFile: existing });
		console.log(`${label} = ${existing.split('/').pop()} (already branded)`);
		writeResults();
		continue;
	}
	try {
		const result = brandVideo({
			source: entry.source,
			outDir,
			presetId: args.preset ?? entry.preset,
			variantId: plan.variantId,
			encoder: entry.encoder,
			...(entry.logoPath ? { logoPath: entry.logoPath } : {}),
			attribution: {
				title: nonEmpty(entry.title) ?? titleFromFileName(entry.source),
				creator: nonEmpty(entry.creator) ?? 'Unknown Creator',
				platform: args.platform ?? entry.platform ?? 'X',
				handles: entry.handles !== undefined ? entry.handles : (args.handle ?? '')
			}
		});
		ok += 1;
		results.push({ ...entry, status: 'branded', ...result });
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
