// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const configs = {
	web: 'wrangler.jsonc',
	generation: 'wrangler.generation.jsonc',
	assets: 'wrangler.assets.jsonc',
	quality: 'wrangler.quality.jsonc'
};

const target = process.argv[2];
const config = configs[target];
if (!config) {
	throw new Error(`unknown_dev_deploy_target:${target ?? 'missing'}`);
}
const extraArgs = process.argv.slice(3);
const wranglerExtraArgs = [];
if (extraArgs.length > 0) {
	const isQualityNoRollout =
		target === 'quality' &&
		((extraArgs.length === 1 && extraArgs[0] === '--containers-rollout=none') ||
			(extraArgs.length === 2 &&
				extraArgs[0] === '--containers-rollout' &&
				extraArgs[1] === 'none'));
	if (!isQualityNoRollout) {
		throw new Error('unexpected_dev_deploy_argument');
	}
	wranglerExtraArgs.push('--containers-rollout', 'none');
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], {
	cwd: root,
	encoding: 'utf8'
}).trim();
if (!/^[0-9a-f]{40}$/.test(sourceSha)) {
	throw new Error('source_sha_unavailable');
}

const dirty = execFileSync('git', ['status', '--porcelain'], {
	cwd: root,
	encoding: 'utf8'
}).trim();
if (dirty) {
	throw new Error('dirty_worktree_refuses_exact_source_deploy');
}

// Deploy precondition: the configuration guard must pass before any wrangler
// call. Every current target deploys to `dev`; a production deploy must run the
// `deploy:prod:guard` verb (`--env prod`), which refuses on a shared D1 id.
try {
	execFileSync(process.execPath, ['scripts/config-verify.mjs', '--env', 'dev'], {
		cwd: root,
		stdio: 'inherit'
	});
} catch {
	throw new Error('config_verify_deploy_gate_failed');
}

if (target === 'web') {
	execFileSync('pnpm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
}

execFileSync(
	'pnpm',
	[
		'exec',
		'wrangler',
		'deploy',
		'--config',
		config,
		'--env',
		'dev',
		'--tag',
		sourceSha,
		'--message',
		`dev ${target} from ${sourceSha}`,
		'--strict',
		'--keep-vars',
		...wranglerExtraArgs
	],
	{ cwd: root, stdio: 'inherit' }
);
