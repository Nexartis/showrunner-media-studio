// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	CLASS_D1_SHARED,
	CLASS_RELEASE_MANIFEST_DRIFT,
	parseJsonc,
	verify
} from './config-verify.mjs';

const roles = ['web', 'generation', 'assets', 'quality'];
const config = (role) => (role === 'web' ? 'wrangler.jsonc' : 'wrangler.' + role + '.jsonc');
const files = [...roles.map(config), 'release-manifest.json', 'package.json'];
const fixture = Object.fromEntries(
	files.map((file) => [file, parseJsonc(readFileSync(file, 'utf8'))])
);
const root = mkdtempSync(join(tmpdir(), 'studio-prod-'));
function check(mutator) {
	const copy = structuredClone(fixture);
	const envs = Object.fromEntries(roles.map((role) => [role, copy[config(role)].env.prod]));
	mutator?.(envs, copy);
	for (const file of files) writeFileSync(join(root, file), JSON.stringify(copy[file]));
	return verify({ root, mode: 'deploy', env: 'prod' });
}
try {
	assert.equal(check().ok, true);
	const prod = roles.map((role) => fixture[config(role)].env.prod);
	const [web, generation, assets, quality] = prod;
	for (const worker of prod) {
		assert.equal(worker.workers_dev, false);
		assert.equal(worker.preview_urls, false);
		assert.deepEqual(worker.r2_buckets, [
			{ binding: 'STUDIO_MEDIA', bucket_name: 'musicvideoshow-media-studio-prod-media' }
		]);
		assert.ok(worker.name.endsWith('-prod'));
	}
	assert.equal(web.vars.MAX_DAILY_SPEND_USD, '0');
	assert.equal(generation.vars.MAX_DAILY_SPEND_USD, '0');
	assert.equal(generation.vars.PROVIDER_CALLBACKS_ENABLED, 'false');
	assert.equal(generation.vars.ASSET_BROKER_BASE_URL, web.vars.ASSET_BROKER_BASE_URL);
	assert.equal('https://' + assets.routes[0].pattern, web.vars.ASSET_BROKER_BASE_URL);
	assert.equal(generation.services[0].service, quality.name);
	assert.match(quality.containers[0].image, /@sha256:[a-f0-9]{64}$/u);
	assert.equal(quality.d1_databases, undefined);
	const queue = web.queues.producers[0].queue;
	assert.equal(queue, 'musicvideoshow-media-studio-prod-generation');
	assert.equal(generation.queues.consumers[0].queue, queue);
	assert.equal(generation.queues.consumers[0].dead_letter_queue, queue + '-dlq');
	assert.equal(generation.workflows[0].name, queue + '-workflow');
	for (const mutate of [
		(p, c) => {
			c[config('assets')].env.dev.d1_databases = p.web.d1_databases;
		},
		(p, c) => {
			c[config('web')].d1_databases = p.web.d1_databases;
		},
		(p, c) => {
			p.generation.d1_databases = c[config('web')].env.dev.d1_databases;
		},
		(p) => {
			p.quality.d1_databases = p.web.d1_databases;
		},
		(p) => {
			p.web.d1_databases.push(p.web.d1_databases[0]);
		},
		(p) => {
			p.assets.d1_databases[0].binding = 'OTHER';
		},
		(p) => {
			p.assets.d1_databases[0].database_name = 'other';
		},
		(p) => {
			p.assets.name = 'another-prod';
		},
		(p) => {
			p.web.account_id = 'other';
		},
		(p) => {
			p.web.main = 'other.ts';
		},
		(_, c) => {
			c[config('generation')].account_id = 'other';
		},
		(p) => {
			p.generation.vars.ENVIRONMENT = 'dev';
		},
		(p) => {
			delete p.assets.d1_databases;
		},
		(p) => {
			for (const role of ['web', 'assets', 'generation'])
				p[role].d1_databases[0].database_id = 'other';
		}
	]) {
		const result = check(mutate);
		assert.equal(result.ok, false, mutate.toString());
		assert.equal(result.class, CLASS_D1_SHARED);
	}
	const versionDrift = check((_, c) => {
		c['release-manifest.json'].version = '0.0.0';
	});
	assert.equal(versionDrift.ok, false);
	assert.equal(versionDrift.class, CLASS_RELEASE_MANIFEST_DRIFT);
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log('PASS production Worker bindings and Studio D1 isolation');
