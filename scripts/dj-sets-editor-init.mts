/**
 * Initialise the compilation editor catalog + state from the v2 plans.
 *
 * The catalog is the filesystem inventory enriched with every metadata plane
 * already on disk:
 *   - `.media-studio/artifacts/analysis/<sha256>.json` (technical + safety)
 *   - `.media-studio/artifacts/curation-inventory-cache.json` (sha/size/mtime)
 *   - any `showrunner-*.json` / `did-*.json` bundles under
 *     `.media-studio/artifacts/`
 *
 *   npx tsx scripts/dj-sets-editor-init.mts
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseAnalysisRecord, type AnalysisRecord } from '../src/lib/server/analysis/contracts.ts';
import {
	countCatalogMetadataFields,
	enrichCatalogItem,
	indexShowrunnerMetadata,
	lookupShowrunnerMetadata,
	parseShowrunnerMetadataDocument,
	type CatalogBaseItem,
	type InventoryMetadataSource,
	type ShowrunnerMetadataRecord
} from '../src/lib/curation/metadata.ts';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const COLLECTION =
	process.env.DJ_SETS_SOURCE ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/lunavega-root-2026-11-21-plus';
const BUMPERS =
	process.env.DJ_SETS_BUMPERS ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/_Bumpers';
const ARTIFACTS = process.env.MEDIA_STUDIO_ARTIFACT_ROOT
	? resolve(process.env.MEDIA_STUDIO_ARTIFACT_ROOT)
	: join(REPO, '.media-studio', 'artifacts');
const OUT = join(ARTIFACTS, 'dj-sets-drafts-v2');
const PLANS = join(OUT, 'plans');

interface AnalysisLookup {
	bySha256: Map<string, AnalysisRecord>;
	byPath: Map<string, AnalysisRecord>;
	read: number;
	invalid: number;
}

interface InventoryLookup {
	entries: Record<string, InventoryMetadataSource>;
	read: number;
}

interface ShowrunnerLookupResult {
	records: ShowrunnerMetadataRecord[];
	files: number;
	invalid: number;
}

async function list(dir: string): Promise<string[]> {
	const { stdout } = await run('find', [
		dir,
		'-type',
		'f',
		'(',
		'-iname',
		'*.mp4',
		'-o',
		'-iname',
		'*.mov',
		'-o',
		'-iname',
		'*.m4v',
		')'
	]);
	return stdout
		.split('\n')
		.filter(Boolean)
		.filter((path) => !basename(path).startsWith('._'))
		.sort();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

function asNumber(value: unknown): number | undefined {
	const parsed =
		typeof value === 'number'
			? value
			: typeof value === 'string' && value.trim()
				? Number(value)
				: Number.NaN;
	return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Use the exact video stream clock. The container can include an audio tail.
 * Descriptive metadata still comes from the named source tiers.
 */
async function duration(path: string): Promise<number> {
	const { stdout } = await run(
		'ffprobe',
		['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=duration_ts,time_base', '-of', 'json', path],
		{ maxBuffer: 1024 * 1024, encoding: 'utf8' }
	);
	const { streams } = JSON.parse(stdout) as { streams?: { duration_ts?: number; time_base?: string }[] };
	const video = streams?.[0];
	const [numerator, denominator] = (video?.time_base ?? '').split('/').map(Number);
	const seconds = (asNumber(video?.duration_ts) ?? 0) * numerator / denominator;
	if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('probe_video_duration_invalid');
	return seconds;
}

/** All analysis records under the artifact root, keyed by digest and path. */
async function loadAnalysis(): Promise<AnalysisLookup> {
	const bySha256 = new Map<string, AnalysisRecord>();
	const byPath = new Map<string, AnalysisRecord>();
	let read = 0;
	let invalid = 0;
	const directory = join(ARTIFACTS, 'analysis');
	let names: string[];
	try {
		names = await readdir(directory);
	} catch {
		return { bySha256, byPath, read, invalid };
	}
	for (const name of names) {
		if (!name.endsWith('.json')) continue;
		try {
			const record = parseAnalysisRecord(JSON.parse(await readFile(join(directory, name), 'utf8')));
			bySha256.set(record.sha256, record);
			byPath.set(resolve(record.path), record);
			read += 1;
		} catch {
			// Malformed record is omitted, never turned into a fabricated verdict.
			invalid += 1;
		}
	}
	return { bySha256, byPath, read, invalid };
}

/** The curation inventory cache, keyed by absolute path. */
async function loadInventory(): Promise<InventoryLookup> {
	const entries: Record<string, InventoryMetadataSource> = {};
	try {
		const parsed = asRecord(
			JSON.parse(await readFile(join(ARTIFACTS, 'curation-inventory-cache.json'), 'utf8'))
		);
		if (parsed?.schemaVersion === 1 && asRecord(parsed.entries)) {
			Object.assign(entries, parsed.entries as Record<string, InventoryMetadataSource>);
		}
	} catch {
		// A missing or empty cache is a cold enrichment, never an error.
	}
	return { entries, read: Object.keys(entries).length };
}

async function findMetadataFiles(
	directory: string,
	depth = 0,
	acc: string[] = []
): Promise<string[]> {
	if (depth > 6) return acc;
	let entries;
	try {
		entries = await readdir(directory, { withFileTypes: true });
	} catch {
		return acc;
	}
	for (const entry of entries) {
		if (entry.isSymbolicLink()) continue;
		const full = join(directory, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === 'node_modules') continue;
			await findMetadataFiles(full, depth + 1, acc);
			continue;
		}
		if (!entry.isFile()) continue;
		if (/^(?:showrunner|did)-.*\.json$/u.test(entry.name)) acc.push(full);
	}
	return acc;
}

/** Showrunner/DID bundles present under the artifact root. */
async function loadShowrunner(): Promise<ShowrunnerLookupResult> {
	const records: ShowrunnerMetadataRecord[] = [];
	let files = 0;
	let invalid = 0;
	for (const file of await findMetadataFiles(ARTIFACTS)) {
		try {
			const document = JSON.parse(await readFile(file, 'utf8'));
			records.push(...parseShowrunnerMetadataDocument(document));
			files += 1;
		} catch {
			invalid += 1;
		}
	}
	return { records, files, invalid };
}

async function existingJson(path: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(path, 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

async function main() {
	await mkdir(OUT, { recursive: true });
	const catalogOnly = process.argv.includes('--catalog-only');
	const outputCatalog = join(OUT, 'catalog-v2.json');
	const outputState = join(OUT, 'state-v2.json');
	const [existingCatalog, existingState] = await Promise.all([existingJson(outputCatalog), existingJson(outputState)]);
	if (asRecord(existingCatalog)?.programmeMedia || (!catalogOnly && existingState !== null)) {
		throw new Error('editor_init_existing_programme: use a separate artifact directory for initialization');
	}
	const temporaryCatalog = `${outputCatalog}.${process.pid}.tmp`;
	const [analysis, inventory, showrunner] = await Promise.all([
		loadAnalysis(),
		loadInventory(),
		loadShowrunner()
	]);
	const showrunnerIndex = indexShowrunnerMetadata(showrunner.records);

	const pending: (CatalogBaseItem & { mtimeMs: number })[] = [];
	let skipped = 0;
	for (const [kind, dir] of [
		['clip', COLLECTION],
		['bumper', BUMPERS]
	] as const) {
		for (const path of await list(dir)) {
			try {
				pending.push({
					id: path,
					path,
					name: basename(path),
					kind,
					durationSeconds: await duration(path),
					mtimeMs: (await stat(path)).mtimeMs
				});
			} catch (error) {
				skipped += 1;
				console.warn(
					`skip ${basename(path)}: ${error instanceof Error ? error.message : String(error)}`
				);
			}
		}
	}

	const items = pending.map((base) => {
		const cached = inventory.entries[base.path] ?? inventory.entries[resolve(base.path)];
		// The inventory cache contributes identity/bytes only; its probe block is
		// not a metadata source for the catalog (precedence stays honest).
		const inventorySource: InventoryMetadataSource = cached
			? {
					...(cached.sha256 === undefined ? {} : { sha256: cached.sha256 }),
					...(cached.size === undefined ? {} : { size: cached.size }),
					...(cached.mtimeMs === undefined ? {} : { mtimeMs: cached.mtimeMs })
				}
			: {};
		const cachedSha = typeof cached?.sha256 === 'string' ? cached.sha256 : undefined;
		const record =
			analysis.byPath.get(resolve(base.path)) ??
			(cachedSha ? analysis.bySha256.get(cachedSha) : undefined);
		const sha256 = record?.sha256 ?? cachedSha;
		const showrunnerRecord = lookupShowrunnerMetadata(showrunnerIndex, {
			path: base.path,
			name: base.name,
			...(sha256 ? { sha256 } : {})
		});
		return { ...enrichCatalogItem(base, {
			analysis: record,
			inventory: inventorySource,
			...(showrunnerRecord ? { showrunner: showrunnerRecord } : {})
		}), mtimeMs: base.mtimeMs };
	});

	await writeFile(
		temporaryCatalog,
		JSON.stringify(
			{ schema: 'aimvs-catalog/v1', collection: COLLECTION, bumpers: BUMPERS, items },
			null,
			2
		) + '\n'
	);

	await rename(temporaryCatalog, outputCatalog);
	if (catalogOnly) {
		console.log(`refreshed ${items.length} catalog items from ${showrunner.records.length} Showrunner records`);
		return;
	}
	const planFiles = (await readdir(PLANS))
		.filter((name) => name.endsWith('.json'))
		.map((name) => join(PLANS, name))
		.sort();
	const comps = [] as { id: string; name: string; targetMinutes: number; clipIds: string[] }[];
	for (const file of planFiles) {
		const plan = JSON.parse(await readFile(file, 'utf8')) as {
			title?: string;
			targetFrames?: number;
			fps?: number;
			segments: { kind: string; id: string }[];
		};
		const name = basename(file, '.json');
		comps.push({
			id: name,
			name: plan.title ?? name.replace('comp-', 'Compilation '),
			targetMinutes: (plan.targetFrames ?? 54_000) / ((plan.fps ?? 30) * 60),
			clipIds: plan.segments
				.filter((segment) => segment.kind === 'clip')
				.map((segment) => segment.id)
		});
	}
	comps.sort((left, right) => left.id.localeCompare(right.id));
	await writeFile(
		outputState,
		JSON.stringify({ schema: 'aimvs-editor-state/v1', revision: 1, comps }, null, 2) + '\n'
	);
	await copyFile(join(REPO, 'scripts', 'dj-sets-editor.html'), join(OUT, 'editor.html'));

	const counts = countCatalogMetadataFields(items);
	const fieldSummary = Object.entries(counts)
		.map(([field, count]) => `${field}=${count}`)
		.join(' ');
	const sized = items.filter((item) => item.sizeBytes !== undefined).length;
	const timed = items.filter((item) => item.mtimeMs !== undefined).length;
	console.log(`catalog items=${items.length} comps=${comps.length} skipped=${skipped}`);
	console.log(
		`metadata analysis=${analysis.read} (invalid=${analysis.invalid}) inventory=${inventory.read} ` +
			`showrunnerFiles=${showrunner.files} (invalid=${showrunner.invalid}) ` +
			`showrunnerRecords=${showrunner.records.length}`
	);
	console.log(`fields ${fieldSummary} sizeBytes=${sized} mtimeMs=${timed}`);
	console.log(`wrote ${join(OUT, 'catalog-v2.json')} and ${join(OUT, 'state-v2.json')}`);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
