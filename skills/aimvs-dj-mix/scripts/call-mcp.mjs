#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, isAbsolute, resolve } from 'node:path';
const skill = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runtime = JSON.parse(readFileSync(resolve(skill, 'references/runtime.json'), 'utf8'));
if (
	typeof runtime.launcher !== 'string' ||
	!isAbsolute(runtime.launcher) ||
	typeof runtime.sourceRoot !== 'string' ||
	!isAbsolute(runtime.sourceRoot)
) {
	throw new Error(
		'aimvs_skill_runtime_reference_invalid: launcher and sourceRoot must be absolute paths'
	);
}
const require = createRequire(resolve(runtime.sourceRoot, 'package.json'));
const { Client } = await import(
	pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')).href
);
const { StdioClientTransport } = await import(
	pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')).href
);
const tool = process.argv[2];
if (process.argv.length > 4 || ((!tool || tool === 'list') && process.argv[3])) {
	throw new Error('Usage: node call-mcp.mjs [list | <tool-name> [arguments.json]]');
}
const args = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : {};
if (!args || Array.isArray(args) || typeof args !== 'object') {
	throw new Error('aimvs_skill_arguments_invalid: arguments.json must contain an object');
}
const client = new Client({ name: 'aimvs-dj-mix-skill', version: '1.1.0' });
const transport = new StdioClientTransport({
	command: process.execPath,
	args: [runtime.launcher],
	cwd: dirname(runtime.launcher),
	env: process.env,
	stderr: 'inherit'
});
async function listTools() {
	const tools = [];
	const seenCursors = new Set();
	let cursor;
	do {
		const page = await client.listTools(cursor ? { cursor } : undefined);
		tools.push(...page.tools);
		cursor = page.nextCursor;
		if (cursor && seenCursors.has(cursor)) {
			throw new Error('aimvs_skill_inventory_cursor_repeated');
		}
		if (cursor) seenCursors.add(cursor);
	} while (cursor);
	return { tools };
}
try {
	await client.connect(transport);
	const result =
		!tool || tool === 'list'
			? await listTools()
			: await client.callTool({ name: tool, arguments: args }, undefined, {
					timeout: 3_600_000
				});
	process.stdout.write(JSON.stringify(result, null, 2) + '\n');
	if (result.isError) process.exitCode = 1;
} finally {
	await client.close();
}
