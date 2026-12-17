// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const web = await readFile('wrangler.jsonc', 'utf8');
const generation = await readFile('wrangler.generation.jsonc', 'utf8');
const assets = await readFile('wrangler.assets.jsonc', 'utf8');
const quality = await readFile('wrangler.quality.jsonc', 'utf8');
const ignore = await readFile('.gitignore', 'utf8');
const auth = await readFile('src/lib/auth/client.ts', 'utf8');

assert.equal(pkg.private, true);
assert.equal(pkg.packageManager, 'pnpm@10.28.1');
for (const token of [
	'studio-dev.musicvideoshow.ai',
	'STUDIO_DB',
	'STUDIO_MEDIA',
	'GENERATION_QUEUE',
	'RIC_GATEWAY'
])
	assert.ok(web.includes(token), `web config missing ${token}`);
for (const token of [
	'GENERATION_WORKFLOW',
	'dead_letter_queue',
	'max_batch_size',
	'PROVIDER_CALLBACKS_ENABLED'
])
	assert.ok(generation.includes(token), `generation config missing ${token}`);
for (const token of [
	'studio-assets-dev.musicvideoshow.ai',
	'STUDIO_DB',
	'STUDIO_MEDIA',
	'workers/assets/index.ts'
])
	assert.ok(assets.includes(token), `asset broker config missing ${token}`);
for (const token of [
	'musicvideoshow-media-studio-quality-dev',
	'workers/quality/index.ts',
	'workers/quality/Dockerfile',
	'QUALITY_INSPECTOR',
	'STUDIO_MEDIA'
])
	assert.ok(quality.includes(token), `quality config missing ${token}`);
assert.doesNotMatch(
	web,
	/"pattern"\s*:\s*"studio-assets-dev\.musicvideoshow\.ai"/u,
	'web worker must not own asset host'
);
for (const token of ['.sidecar/', '.codesearch.db/', '.serena/', '.media-studio/*.db'])
	assert.ok(ignore.includes(token), `.gitignore missing ${token}`);
assert.match(auth, /must be configured/);
assert.doesNotMatch(auth, /\?\?\s*['"]https:\/\//, 'auth may not carry a fallback authority URL');
for (const [name, config] of [
	['web', 'wrangler.jsonc'],
	['generation', 'wrangler.generation.jsonc'],
	['assets', 'wrangler.assets.jsonc'],
	['quality', 'wrangler.quality.jsonc']
]) {
	const script = pkg.scripts[`check:startup:${name}`];
	assert.match(script, /wrangler check startup/u, `${name} startup gate must run Wrangler`);
	assert.ok(
		script.includes(`--args='--config ${config} --env dev`),
		`${name} startup gate must forward its own config to the internal deploy`
	);
}
console.log('PASS fleet conformance');
