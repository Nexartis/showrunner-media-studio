// SPDX-License-Identifier: MIT
/**
 * Reconcile the local collection with the Showrunner prod catalog.
 *
 *   npx tsx scripts/dj-sets-harvest-showrunner.mts --content /tmp/ric-content.json
 *
 * Reads the `content` rows exported from `ric-db-prod`, matches each collection
 * clip by creator + title + duration, and merges upload date, premiere flag,
 * content/creator DID, status and issue flags into `catalog-v2.json`.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2');
const CATALOG = join(OUT, 'catalog-v2.json');
const METADATA = join(REPO, '.media-studio', 'artifacts', 'showrunner-metadata.json');

type ContentRow = {
	did: string;
	title: string;
	created_at: number;
	genre: string | null;
	status: string;
	creator_name: string;
	creator_did: string;
	duration_seconds: number | null;
};
type CatalogItem = {
	id: string;
	path: string;
	name: string;
	kind: 'clip' | 'bumper';
	durationSeconds: number;
	[key: string]: unknown;
};

const FORCED_PREMIERES = new Set([
	'BchCityAngel_Fire_To_Valhalla.mp4',
	'BchCityAngel_Extraodinary_Man.mp4',
	'NahPlaya_Just_Getting_Started.mp4',
	'Meaner_Christmas_Holler_byBonnie.mp4',
	'Meaner_Hoppity_Hop_Christmas.mp4'
]);

function arg(name: string, fallback: string): string {
	const index = process.argv.indexOf(name);
	if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
	const inline = process.argv.find((value) => value.startsWith(`${name}=`));
	return inline ? inline.split('=').slice(1).join('=') : fallback;
}

const norm = (value: string | null | undefined): string =>
	(value ?? '')
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/gu, ' ')
		.trim();
const tokens = (value: string): Set<string> =>
	new Set(norm(value).split(' ').filter((token) => token.length > 1));
function overlap(left: string, right: string): number {
	const a = tokens(left);
	const b = tokens(right);
	if (a.size === 0 || b.size === 0) return 0;
	let shared = 0;
	for (const token of a) if (b.has(token)) shared += 1;
	return shared / Math.min(a.size, b.size);
}

async function main() {
	const contentPath = arg('--content', '/tmp/ric-content.json');
	const raw = JSON.parse(await readFile(contentPath, 'utf8')) as
		| { results: ContentRow[] }[]
		| { results: ContentRow[] };
	const rows = Array.isArray(raw) ? raw[0].results : raw.results;
	const catalog = JSON.parse(await readFile(CATALOG, 'utf8')) as { items: CatalogItem[] };

	const byCreator = new Map<string, ContentRow[]>();
	for (const row of rows) {
		const key = norm(row.creator_name);
		const bucket = byCreator.get(key);
		if (bucket) bucket.push(row);
		else byCreator.set(key, [row]);
	}

	const metadata: Record<string, unknown> = {};
	let clips = 0;
	let matched = 0;
	let unmatched = 0;
	let premieres = 0;
	const unmatchedNames: string[] = [];

	for (const item of catalog.items) {
		if (item.kind !== 'clip') continue;
		if (/bumper/i.test(item.name)) {
			item.kind = 'bumper';
			item.matched = false;
			item.harvestIssues = ['bumper_not_a_music_video'];
			continue;
		}
		clips += 1;
		const base = item.name.replace(/\.[^.]+$/u, '');
		const [artistRaw, ...rest] = base.split('_');
		const titleRaw = rest.join(' ') || base;
		const artistKey = norm(artistRaw);

		let candidates = byCreator.get(artistKey) ?? [];
		if (candidates.length === 0) {
			for (const [key, bucket] of byCreator) {
				if (key.includes(artistKey) || artistKey.includes(key)) candidates = candidates.concat(bucket);
			}
		}

		let best: ContentRow | undefined;
		let bestScore = 0;
		let bestTitle = 0;
		let bestDuration = Number.POSITIVE_INFINITY;
		for (const row of candidates) {
			const artistExact = norm(row.creator_name) === artistKey;
			const titleSim = overlap(titleRaw, row.title);
			const durationSeconds = Number(row.duration_seconds ?? 0);
			const durationDiff = durationSeconds > 0 ? Math.abs(durationSeconds - item.durationSeconds) : 60;
			const score =
				(artistExact ? 0.5 : 0.3) + 0.4 * titleSim + 0.1 * Math.max(0, 1 - Math.min(durationDiff, 120) / 120);
			if (score > bestScore) {
				bestScore = score;
				best = row;
				bestTitle = titleSim;
				bestDuration = durationDiff;
			}
		}
		if (!best || bestScore < 0.6 || (bestTitle < 0.5 && bestDuration > 3)) {
			best = undefined;
		}
		// Global fallback: near-exact title + duration.
		if (!best) {
			for (const row of rows) {
				const titleSim = overlap(titleRaw, row.title);
				const durationSeconds = Number(row.duration_seconds ?? 0);
				const diff = durationSeconds > 0 ? Math.abs(durationSeconds - item.durationSeconds) : 60;
				if (titleSim >= 0.85 && diff <= 2) {
					best = row;
					bestTitle = titleSim;
					bestDuration = diff;
					break;
				}
			}
		}

		if (!best) {
			unmatched += 1;
			unmatchedNames.push(item.name);
			item.matched = false;
			item.uploadedAt = null;
			item.premiere = false;
			item.harvestIssues = ['unmatched_in_showrunner'];
			metadata[item.path] = {
				name: item.name,
				matched: false,
				issues: ['unmatched_in_showrunner']
			};
			continue;
		}

		matched += 1;
		const premiere = FORCED_PREMIERES.has(item.name) || (best.genre ?? '').toLowerCase() === 'premiere';
		if (premiere) premieres += 1;
		const issues: string[] = [];
		if (best.status !== 'active') issues.push(`status_${best.status}`);
		if (bestDuration > 5) issues.push('duration_mismatch');
		if (bestTitle < 0.5) issues.push('title_mismatch');
		item.matched = true;
		item.uploadedAt = new Date(Number(best.created_at) * 1000).toISOString();
		item.premiere = premiere;
		item.showrunnerStatus = best.status;
		item.contentDid = best.did;
		item.creatorDid = best.creator_did;
		item.creatorName = best.creator_name;
		item.showrunnerTitle = best.title;
		item.showrunnerGenre = best.genre;
		item.harvestIssues = issues;
		metadata[item.path] = {
			name: item.name,
			matched: true,
			uploadedAt: item.uploadedAt,
			premiere,
			status: best.status,
			contentDid: best.did,
			creatorDid: best.creator_did,
			creatorName: best.creator_name,
			title: best.title,
			genre: best.genre,
			durationSeconds: best.duration_seconds,
			issues
		};
	}

	await writeFile(CATALOG, `${JSON.stringify(catalog, null, 2)}\n`);
	await writeFile(
		METADATA,
		`${JSON.stringify({ schema: 'aimvc-showrunner-metadata/v1', source: 'ric-db-prod', harvestedAt: new Date().toISOString(), items: metadata }, null, 2)}\n`
	);

	console.log(`clips=${clips} matched=${matched} unmatched=${unmatched} premieres=${premieres}`);
	if (unmatchedNames.length) console.log('UNMATCHED:', unmatchedNames.join(', '));
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
