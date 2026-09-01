import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const baseUrl = process.env.MEDIA_STUDIO_LOCAL_URL ?? 'http://127.0.0.1:5176';

function safeProjectId(value) {
	if (!/^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/.test(value)) {
		throw new Error('project_id_invalid');
	}
	return value;
}

async function exists(target) {
	try {
		await access(target);
		return true;
	} catch {
		return false;
	}
}

async function exportProject(projectId, outputPath) {
	projectId = safeProjectId(projectId);
	if (!outputPath) throw new Error('export_output_path_required');
	const destination = path.resolve(outputPath);
	if (await exists(destination)) throw new Error('export_refuses_overwrite');
	const response = await fetch(`${baseUrl}/api/local/projects/export/${projectId}`, {
		redirect: 'error'
	});
	if (!response.ok)
		throw new Error(`project_export_failed:${response.status}:${await response.text()}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	const stage = `${destination}.tmp-${process.pid}`;
	await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
	await writeFile(stage, bytes, { flag: 'wx', mode: 0o600 });
	await rename(stage, destination);
	return { ok: true, operation: 'export', projectId, outputPath: destination };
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
