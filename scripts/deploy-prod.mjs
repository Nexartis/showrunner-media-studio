// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, lstatSync } from 'node:fs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2];
if (!['web', 'generation', 'quality', 'assets'].includes(target) || process.argv.length !== 3)
	throw new Error('expected_one_production_target');
const config = target === 'web' ? 'wrangler.jsonc' : 'wrangler.' + target + '.jsonc';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const run = (...args) => execFileSync('pnpm', args, { cwd: root, stdio: 'inherit' });
const sha = git('rev-parse', 'HEAD');
function verifyTip() {
	if (
		!/^[a-f0-9]{40}$/u.test(sha) ||
		git('rev-parse', 'HEAD') !== sha ||
		git('status', '--porcelain')
	)
		throw new Error('expected_clean_production_checkout');
	const prodRef = 'refs/heads/prod';
	const row = git(
		'ls-remote',
		'https://github.com/Nexartis/showrunner-media-studio.git',
		prodRef
	);
	const [tip, ref, ...extra] = row.split(/[ \t]+/u);
	if (tip !== sha || ref !== prodRef || extra.length) throw new Error('not_current_studio_production_commit');
}
verifyTip();
run('run', 'deploy:prod:guard');
run('exec', 'node', 'scripts/test-production-config.mjs');
const secretArgs = [];
// Bootstrap only. Subsequent deployments preserve existing Worker secrets.
if (target !== 'quality' && process.env.STUDIO_BROKER_SECRETS_FILE) {
	const path = resolve(process.env.STUDIO_BROKER_SECRETS_FILE);
	const stat = lstatSync(path);
	if (!stat.isFile() || stat.mode & 0o077) throw new Error('expected_private_broker_file');
	const secret = JSON.parse(readFileSync(path, 'utf8'));
	if (
		Object.keys(secret).length !== 1 ||
		typeof secret.ASSET_BROKER_SECRET !== 'string' ||
		secret.ASSET_BROKER_SECRET.trim().length < 32
	)
		throw new Error('invalid_broker_secret_file');
	secretArgs.push('--secrets-file', path);
}
if (target === 'web') run('run', 'build');
verifyTip();
run(
	'exec',
	'wrangler',
	'deploy',
	'--config',
	config,
	'--env',
	'prod',
	'--tag',
	sha,
	'--message',
	'prod ' + target + ' from ' + sha,
	'--strict',
	'--keep-vars',
	...secretArgs
);
