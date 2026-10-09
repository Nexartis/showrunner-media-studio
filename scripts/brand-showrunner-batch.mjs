// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Brand a batch of Showrunner source videos through an AIMVS finishing template
// (default: music-video), each with its own real title/creator credit, using the
// same product finishing path as the single-video CLI. Writes a JSON result
// manifest so a run is resumable and auditable.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { brandVideo, brandedOutputPath } from './brand-showrunner-video.mjs';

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

const args = parseArgs(process.argv.slice(2));
if (!args.manifest) {
	console.error(
		'usage: tsx scripts/brand-showrunner-batch.mjs --manifest <entries.json> [--out <dir>] [--preset music-video] [--platform IG] [--handle @aimvshow] [--results <file>] [--force]'
	);
	process.exit(2);
}

const force = args.force === 'true';

const manifestPath = resolve(cwd, args.manifest);
const entries = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (!Array.isArray(entries)) throw new Error('manifest_must_be_array');

const outDir = resolve(cwd, args.out ?? '.media-studio/branded');
const resultsPath = resolve(cwd, args.results ?? `${manifestPath.replace(/\.json$/u, '')}.results.json`);

const results = [];
let ok = 0;
let failed = 0;
const startedAt = new Date().toISOString();
for (const [index, entry] of entries.entries()) {
	const label = `[${index + 1}/${entries.length}]`;
	if (!entry.source || !existsSync(resolve(cwd, entry.source))) {
		failed += 1;
		results.push({ ...entry, status: 'skipped', reason: 'source_not_found' });
		console.error(`${label} SKIP ${entry.title ?? entry.source} (source_not_found)`);
		continue;
	}
	const existing = brandedOutputPath({
		source: entry.source,
		outDir,
		presetId: args.preset ?? entry.preset
	});
	if (!force && existsSync(existing)) {
		ok += 1;
		results.push({ ...entry, status: 'already_branded', outputFile: existing });
		console.log(`${label} = ${existing.split('/').pop()} (already branded)`);
		writeFileSync(
			resultsPath,
			JSON.stringify({ startedAt, updatedAt: new Date().toISOString(), ok, failed, results }, null, 2)
		);
		continue;
	}
	try {
		const result = brandVideo({
			source: entry.source,
			outDir,
			presetId: args.preset ?? entry.preset,
			encoder: entry.encoder,
			attribution: {
				title: entry.title ?? '',
				creator: entry.creator ?? '',
				platform: args.platform ?? entry.platform ?? 'IG',
				handles: args.handle ?? entry.handles ?? '@aimvshow'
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
	writeFileSync(
		resultsPath,
		JSON.stringify({ startedAt, updatedAt: new Date().toISOString(), ok, failed, results }, null, 2)
	);
}

console.log(`\nbranded ${ok}/${entries.length}, failed ${failed} → ${resultsPath}`);
if (failed > 0) process.exitCode = 1;
