// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dependencies = resolve(here, '../../node_modules');
const helper = resolve(here, '../../skills/aimvs-dj-mix/scripts/call-mcp.mjs');

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-skill-launcher-'));
	const skill = join(root, 'skill');
	const release = join(root, 'release');
	const sourceRoot = join(release, 'source');
	for (const path of [join(skill, 'scripts'), join(skill, 'references'), sourceRoot]) {
		mkdirSync(path, { recursive: true });
	}
	symlinkSync(dependencies, join(sourceRoot, 'node_modules'), 'dir');
	writeFileSync(join(sourceRoot, 'package.json'), '{"type":"module"}\n');
	copyFileSync(helper, join(skill, 'scripts/call-mcp.mjs'));
	const marker = join(root, 'launcher-started.json');
	const launcher = join(release, 'launch.mjs');
	writeFileSync(
		launcher,
		`
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const release = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(release, 'runtime.json'), 'utf8'));
const require = createRequire(join(config.sourceRoot, 'package.json'));
const { Server } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/server/index.js')).href);
const { StdioServerTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/server/stdio.js')).href);
const { ListToolsRequestSchema, CallToolRequestSchema } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/types.js')).href);
writeFileSync(config.marker, JSON.stringify({ cwd: process.cwd(), selectedLauncher: true }));
const server = new Server({ name: 'isolated-launcher-fixture', version: '1' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async request => ({
  tools: [{ name: request.params?.cursor ? 'fixture_second_page' : 'fixture_capabilities_get', inputSchema: { type: 'object' } }],
  ...(request.params?.cursor ? {} : { nextCursor: 'page-2' })
}));
server.setRequestHandler(CallToolRequestSchema, async request => ({
  content: [{ type: 'text', text: JSON.stringify({ sourceSha: 'fixture-source', arguments: request.params.arguments }) }]
}));
await server.connect(new StdioServerTransport());
`
	);
	writeFileSync(join(release, 'runtime.json'), JSON.stringify({ sourceRoot, marker }));
	// These are the only fields in the current installed skill reference.
	writeFileSync(join(skill, 'references/runtime.json'), JSON.stringify({ launcher, sourceRoot }));
	return {
		root,
		release,
		marker,
		call(args: string[]) {
			return spawnSync(process.execPath, [join(skill, 'scripts/call-mcp.mjs'), ...args], {
				encoding: 'utf8',
				timeout: 20_000
			});
		}
	};
}

test('uses the installed launcher/sourceRoot contract for inventory and tool calls', () => {
	const current = fixture();
	try {
		const list = current.call(['list']);
		expect(list.status, list.stderr).toBe(0);
		expect(JSON.parse(list.stdout).tools[0].name).toBe('fixture_capabilities_get');
		expect(JSON.parse(list.stdout).tools[1].name).toBe('fixture_second_page');
		expect(JSON.parse(readFileSync(current.marker, 'utf8'))).toEqual({
			cwd: realpathSync(current.release),
			selectedLauncher: true
		});
		const args = join(current.root, 'arguments.json');
		writeFileSync(args, JSON.stringify({ projectId: 'fixture-project' }));
		const result = current.call(['fixture_capabilities_get', args]);
		expect(result.status, result.stderr).toBe(0);
		const value = JSON.parse(JSON.parse(result.stdout).content[0].text);
		expect(value).toEqual({
			sourceSha: 'fixture-source',
			arguments: { projectId: 'fixture-project' }
		});
	} finally {
		rmSync(current.root, { recursive: true, force: true });
	}
});

test('rejects non-object tool arguments before starting a runtime', () => {
	const current = fixture();
	try {
		const args = join(current.root, 'arguments.json');
		writeFileSync(args, '[]');
		const result = current.call(['fixture_capabilities_get', args]);
		expect(result.status).not.toBe(0);
		expect(result.stderr).toMatch(/aimvs_skill_arguments_invalid/);
		expect(existsSync(current.marker)).toBe(false);
	} finally {
		rmSync(current.root, { recursive: true, force: true });
	}
});
