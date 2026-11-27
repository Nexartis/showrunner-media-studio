/**
 * Initialise the compilation editor catalog + state from the v2 plans.
 *   npx tsx scripts/dj-sets-editor-init.mts
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const COLLECTION =
	process.env.DJ_SETS_SOURCE ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/lunavega-root-2026-11-21-plus';
const BUMPERS =
	process.env.DJ_SETS_BUMPERS ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/_Bumpers';
const OUT = join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2');
const PLANS = join(OUT, 'plans');

async function list(dir: string): Promise<string[]> {
	const { stdout } = await run('find', [
		dir, '-type', 'f', '(', '-iname', '*.mp4', '-o', '-iname', '*.mov', '-o', '-iname', '*.m4v', ')'
	]);
	return stdout.split('\n').filter(Boolean).filter((path) => !basename(path).startsWith('._')).sort();
}

async function duration(path: string): Promise<number> {
	const { stdout } = await run('ffprobe', [
		'-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path
	]);
	return Number(stdout.trim());
}

async function main() {
	await mkdir(OUT, { recursive: true });
	const items = [] as { id: string; path: string; name: string; kind: 'clip' | 'bumper'; durationSeconds: number }[];
	for (const [kind, dir] of [
		['clip', COLLECTION],
		['bumper', BUMPERS]
	] as const) {
		for (const path of await list(dir)) {
			try {
				items.push({ id: path, path, name: basename(path), kind, durationSeconds: await duration(path) });
			} catch {
				// unreadable media is omitted from the catalog
			}
		}
	}
	await writeFile(
		join(OUT, 'catalog-v2.json'),
		JSON.stringify({ schema: 'aimvs-catalog/v1', collection: COLLECTION, bumpers: BUMPERS, items }, null, 2) + '\n'
	);

	const planFiles = (await readdir(PLANS))
		.filter((name) => name.endsWith('.json'))
		.map((name) => join(PLANS, name))
		.sort();
	const comps = [] as { id: string; name: string; clipIds: string[] }[];
	for (const file of planFiles) {
		const plan = JSON.parse(await readFile(file, 'utf8')) as {
			segments: { kind: string; id: string }[];
		};
		const name = basename(file, '.json');
		comps.push({
			id: name,
			name: name.replace('comp-', 'Compilation '),
			clipIds: plan.segments.filter((segment) => segment.kind === 'clip').map((segment) => segment.id)
		});
	}
	comps.sort((left, right) => left.id.localeCompare(right.id));
	await writeFile(
		join(OUT, 'state-v2.json'),
		JSON.stringify({ schema: 'aimvs-editor-state/v1', revision: 1, comps }, null, 2) + '\n'
	);
	await copyFile(join(REPO, 'scripts', 'dj-sets-editor.html'), join(OUT, 'editor.html'));
	console.log(`catalog items=${items.length} comps=${comps.length}`);
	console.log(`wrote ${join(OUT, 'catalog-v2.json')} and ${join(OUT, 'state-v2.json')}`);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
