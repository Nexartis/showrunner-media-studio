// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { assertSafeProjectBundle } from '../src/lib/server/local-sqlite/project-bundle.ts';
import { isSafeSegment } from '../src/lib/server/safe-segment.ts';

const baseUrl = process.env.MEDIA_STUDIO_LOCAL_URL ?? 'http://127.0.0.1:5176';

function safeProjectId(value) {
	if (!isSafeSegment(value)) {
		throw new Error('project_id_invalid');
	}
	return value;
}

async function exportProject(projectId, outputPath) {
	projectId = safeProjectId(projectId);
	if (!outputPath) throw new Error('export_output_path_required');
	const destination = path.resolve(outputPath);
	const response = await fetch(`${baseUrl}/api/local/projects/export/${projectId}`, {
		redirect: 'error'
	});
	if (!response.ok)
		throw new Error(`project_export_failed:${response.status}:${await response.text()}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	const exported = JSON.parse(bytes.toString('utf8'));
	assertSafeProjectBundle(exported);
	const stage = `${destination}.tmp-${process.pid}-${randomUUID()}`;
	await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
	try {
		const handle = await open(stage, 'wx', 0o600);
		try {
			await handle.writeFile(bytes);
			await handle.sync();
		} finally {
			await handle.close();
		}
		try {
			await link(stage, destination);
		} catch (error) {
			if (error?.code !== 'EEXIST') throw error;
			const existing = JSON.parse(await readFile(destination, 'utf8'));
			assertSafeProjectBundle(existing);
			if (
				existing.projectId === exported.projectId &&
				existing.payloadSha256 === exported.payloadSha256
			) {
				return {
					ok: true,
					operation: 'export',
					projectId,
					outputPath: destination,
					payloadSha256: exported.payloadSha256,
					idempotentReplay: true
				};
			}
			throw new Error('export_refuses_overwrite', { cause: error });
		}
		return {
			ok: true,
			operation: 'export',
			projectId,
			outputPath: destination,
			payloadSha256: exported.payloadSha256
		};
	} finally {
		await rm(stage, { force: true });
	}
}

async function importProject(inputPath) {
	if (!inputPath) throw new Error('import_bundle_path_required');
	const source = path.resolve(inputPath);
	const bundle = JSON.parse(await readFile(source, 'utf8'));
	const response = await fetch(`${baseUrl}/api/local/projects/import`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			origin: baseUrl,
			'sec-fetch-site': 'same-origin'
		},
		body: JSON.stringify(bundle),
		redirect: 'error'
	});
	if (!response.ok)
		throw new Error(`project_import_failed:${response.status}:${await response.text()}`);
	return { ok: true, operation: 'import', inputPath: source, result: await response.json() };
}

const command = process.argv[2];
const result =
	command === 'export'
		? await exportProject(process.argv[3] ?? '', process.argv[4])
		: command === 'import'
			? await importProject(process.argv[3])
			: (() => {
					throw new Error(
						'Usage: project-transfer.mjs export <project-id> <output-file> | import <bundle-file>'
					);
				})();
console.log(JSON.stringify(result));
