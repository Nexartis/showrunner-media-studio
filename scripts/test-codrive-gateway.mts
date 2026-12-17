// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

// Run the checked-out Gen AI cube over real loopback HTTP. Only Workers AI is simulated.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { GATEWAY_PROFILE } from '../src/lib/server/agent-os/nexartis-gateway.ts';

const cube = resolve(
	process.env.GEN_AI_REPO_DIR ?? '../gen-ai',
	'packages/cubicube-resource-cube/src/lib/ai/invoke-gateway.ts'
);
const { handleGenAiCapabilities, handleGenAiInvoke } = await import(pathToFileURL(cube).href);
const dir = mkdtempSync(join(tmpdir(), 'codrive-gen-ai-'));
const service = {
	GEN_AI_API_TOKEN: randomBytes(32).toString('hex'),
	GEN_AI_GATEWAY_ID: 'showrunner-codrive-test',
	GEN_AI_TENANT_ID: 'showrunner-studio-test',
	GEN_AI_GATEWAY_MODEL: '@cf/meta/llama-4-scout-17b-16e-instruct'
};
const invocations = new Set<string>();
const AI = {
	async run(
		model: string,
		input: { messages: { content: string }[]; stream: boolean },
		options: {
			gateway: {
				id: string;
				skipCache: boolean;
				collectLog: boolean;
				metadata: { invoke_id: string };
			};
		}
	) {
		assert.equal(model, service.GEN_AI_GATEWAY_MODEL);
		assert.equal(input.stream, true);
		const route = options.gateway;
		assert.equal(route.id, service.GEN_AI_GATEWAY_ID);
		assert.equal(route.skipCache, true);
		assert.equal(route.collectLog, false);
		assert.match(route.metadata.invoke_id, /^inv_/);
		invocations.add(route.metadata.invoke_id);
		const prompt = input.messages.at(-1)?.content;
		const text =
			prompt === 'Suggest a title for a lunar dance show.' ? 'Moonlit Steps 🌙' : 'READY';
		const done = prompt === 'Simulate interrupted inference.' ? '' : 'data: [DONE]\n\n';
		return new Response('data: ' + JSON.stringify({ response: text }) + '\n\n' + done).body;
	}
};
const server = createServer(async (req, res) => {
	try {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const request = new Request('http://127.0.0.1' + req.url, {
			method: req.method,
			headers: req.headers as Record<string, string>,
			body: chunks.length ? Buffer.concat(chunks) : undefined
		});
		const handler =
			req.url === '/api/gen-ai/v1/capabilities'
				? handleGenAiCapabilities
				: req.url === '/api/gen-ai/v1/invoke'
					? handleGenAiInvoke
					: null;
		assert.ok(handler);
		const response = await handler({ request, platform: { env: { ...service, AI } } });
		res.writeHead(response.status, Object.fromEntries(response.headers));
		for await (const chunk of response.body) res.write(chunk);
		res.end();
	} catch {
		res.destroy();
	}
});
try {
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const addr = server.address();
	assert.ok(addr && typeof addr === 'object');
	const url = 'http://127.0.0.1:' + addr.port;
	assert.equal((await fetch(url + '/api/gen-ai/v1/capabilities')).status, 401);
	const env: NodeJS.ProcessEnv = {
		...process.env,
		MEDIA_STUDIO_AGENT_OS_DIR: dir,
		MEDIA_STUDIO_DB_PATH: join(dir, 'control-plane.db'),
		MEDIA_STUDIO_ARTIFACT_ROOT: join(dir, 'artifacts'),
		MEDIA_STUDIO_INTAKE_ROOT: join(dir, 'intake')
	};
	for (const key of [...Object.keys(service), 'GEN_AI_GATEWAY_URL']) env[key] = '';
	const provision = await promisify(execFile)('pnpm', ['codrive:provision'], {
		env: { ...env, ...service, GEN_AI_GATEWAY_URL: url }
	});
	if (process.platform !== 'win32')
		assert.equal(statSync(join(dir, GATEWAY_PROFILE)).mode & 0o777, 0o600);
	assert.ok([...invocations].some((id) => provision.stdout.includes(id)));
	assert.ok(!provision.stdout.includes(service.GEN_AI_API_TOKEN));
	const snapshot = readFileSync(join(dir, GATEWAY_PROFILE), 'utf8');
	await assert.rejects(
		promisify(execFile)('pnpm', ['codrive:provision', '--replace'], {
			env: {
				...env,
				...service,
				GEN_AI_GATEWAY_URL: url,
				GEN_AI_API_TOKEN: randomBytes(32).toString('hex')
			}
		}),
		/HTTP 401/
	);
	assert.ok(readFileSync(join(dir, GATEWAY_PROFILE), 'utf8') === snapshot);
	console.log(
		'Gen AI cube authorization, provisioning, invocation correlation and private profile passed.'
	);
	// A fresh server receives only the profile directory. No gateway token goes to Playwright.
	const browser = execFile(
		'pnpm',
		['exec', 'playwright', 'test', 'e2e/codrive-gateway.spec.ts', '--retries=0', '--reporter=list'],
		{ env: { ...env, CI: '1', STUDIO_GATEWAY_FIXTURE: '1' } }
	);
	browser.stdout?.pipe(process.stdout);
	browser.stderr?.pipe(process.stderr);
	const code = await new Promise((resolve) => browser.on('close', resolve));
	assert.equal(code, 0);
	assert.equal(invocations.size, 7);
} finally {
	server.close();
	server.closeAllConnections();
	rmSync(dir, { recursive: true, force: true });
}
