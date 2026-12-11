// SPDX-License-Identifier: MIT
/**
 * Set a compilation title in the editor state (carries to render metadata and
 * the delivery/split-sheet flow).
 *
 *   npx tsx scripts/dj-sets-set-title.mts --comp comp-01 --title "Winter Solstice Mix"
 *   npx tsx scripts/dj-sets-set-title.mts --comp comp-01 --title "..." --render
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2');

function arg(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	if (index >= 0) return process.argv[index + 1];
	const inline = process.argv.find((value) => value.startsWith(`${name}=`));
	return inline ? inline.split('=').slice(1).join('=') : undefined;
}

async function main() {
	const compId = arg('--comp');
	const title = arg('--title');
	if (!compId || !/^comp-\d{2}$/u.test(compId)) throw new Error('usage: --comp comp-NN --title "..."');
	if (!title || !title.trim()) throw new Error('usage: --title must be non-empty');
	const path = join(OUT, 'state-v2.json');
	const state = JSON.parse(await readFile(path, 'utf8')) as {
		revision: number;
		comps: { id: string; name?: string; title?: string; targetMinutes?: number; clipIds: string[] }[];
	};
	const comp = state.comps.find((entry) => entry.id === compId);
	if (!comp) throw new Error(`comp not found: ${compId}`);
	comp.title = title.trim();
	state.revision = Number(state.revision || 0) + 1;
	await writeFile(path, `${JSON.stringify(state, null, 2)}\n`);
	console.log(`title set: ${compId} → ${comp.title} (revision ${state.revision})`);
	if (process.argv.includes('--render')) {
		const child = spawn('npx', ['tsx', join(REPO, 'scripts', 'dj-sets-render-state.mts'), '--comp', compId], {
			cwd: REPO,
			stdio: 'inherit'
		});
		await new Promise((resolve) => child.on('exit', resolve));
	}
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
