import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import {
	copyFile,
	lstat,
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile
} from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.MEDIA_STUDIO_DATA_DIR ?? path.join(root, '.media-studio'));
const snapshotDir = path.resolve(
	process.env.MEDIA_STUDIO_SNAPSHOT_DIR ?? path.join(root, '.sidecar', 'wip-snapshots')
);
const sidecarStatePath = path.resolve(
	process.env.MEDIA_STUDIO_SIDECAR_STATE_PATH ?? path.join(root, '.sidecar', 'state.json')
);
const manifestName = 'snapshot-manifest.json';
const schema = 'media-studio-wip-snapshot/v1';

if (
	dataDir === path.parse(dataDir).root ||
	dataDir === path.resolve(homedir()) ||
	dataDir === root ||
	snapshotDir === dataDir ||
	snapshotDir.startsWith(`${dataDir}${path.sep}`)
) {
	throw new Error('maintenance_path_scope_invalid');
}

function sha256(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

function safeLabel(value) {
	if (!/^[a-z0-9][a-z0-9-]{0,48}$/.test(value)) throw new Error('snapshot_label_invalid');
	return value;
}

function safeSnapshotId(value) {
	if (!/^[a-z0-9][a-z0-9-]{0,120}$/.test(value)) throw new Error('snapshot_id_invalid');
	return value;
}

function canonical(value) {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
	return `{${Object.entries(value)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
		.join(',')}}`;
}

async function pathExists(target) {
	try {
		await stat(target);
		return true;
	} catch (error) {
		if (error?.code === 'ENOENT') return false;
		throw error;
	}
}

async function copyTree(source, destination, relative = '') {
	for (const entry of await readdir(source, { withFileTypes: true })) {
		const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
		if (childRelative === 'control-plane.db-wal' || childRelative === 'control-plane.db-shm')
			continue;
		const sourcePath = path.join(source, entry.name);
		const destinationPath = path.join(destination, entry.name);
		const info = await lstat(sourcePath);
		if (info.isSymbolicLink()) throw new Error(`snapshot_symlink_refused:${childRelative}`);
		if (info.isDirectory()) {
			await mkdir(destinationPath, { recursive: true, mode: 0o700 });
			await copyTree(sourcePath, destinationPath, childRelative);
		} else if (info.isFile()) {
			await mkdir(path.dirname(destinationPath), { recursive: true, mode: 0o700 });
			await copyFile(sourcePath, destinationPath);
		} else {
			throw new Error(`snapshot_special_file_refused:${childRelative}`);
		}
	}
}

async function listFileEvidence(directory, relative = '') {
	const evidence = [];
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
		if (childRelative === manifestName) continue;
		const childPath = path.join(directory, entry.name);
		if (entry.isDirectory()) evidence.push(...(await listFileEvidence(childPath, childRelative)));
		else if (entry.isFile()) {
			const bytes = await readFile(childPath);
			evidence.push({ path: childRelative, sha256: sha256(bytes), byteLength: bytes.byteLength });
		} else throw new Error(`snapshot_special_file_refused:${childRelative}`);
	}
	return evidence.sort((left, right) => left.path.localeCompare(right.path));
}

async function snapshot(label) {
	label = safeLabel(label);
	if (!(await pathExists(dataDir))) throw new Error('media_studio_data_missing');
	await mkdir(snapshotDir, { recursive: true, mode: 0o700 });
	const timestamp = new Date().toISOString().replace(/[:.]/g, '-').toLowerCase();
	const snapshotId = `${timestamp}-${label}-${randomUUID().slice(0, 8)}`;
	const stage = path.join(snapshotDir, `.stage-${snapshotId}`);
	const destination = path.join(snapshotDir, snapshotId);
	await mkdir(stage, { recursive: true, mode: 0o700 });
	try {
		await copyTree(dataDir, stage);
		const sourceDatabase = path.join(dataDir, 'control-plane.db');
		if (await pathExists(sourceDatabase)) {
			await rm(path.join(stage, 'control-plane.db'), { force: true });
			const database = new Database(sourceDatabase, { readonly: true, fileMustExist: true });
			try {
				await database.backup(path.join(stage, 'control-plane.db'));
			} finally {
				database.close();
			}
		}
		const files = await listFileEvidence(stage);
		const manifest = {
			schema,
			snapshotId,
			label,
			createdAt: new Date().toISOString(),
			files,
			filesSha256: sha256(canonical(files))
		};
		await writeFile(path.join(stage, manifestName), `${JSON.stringify(manifest, null, 2)}\n`, {
			mode: 0o600
		});
		await rename(stage, destination);
		return { ok: true, operation: 'snapshot', snapshotId, snapshotPath: destination, manifest };
	} catch (error) {
		await rm(stage, { recursive: true, force: true });
		throw error;
	}
}

async function verify(snapshotId) {
	snapshotId = safeSnapshotId(snapshotId);
	const directory = path.join(snapshotDir, snapshotId);
	const manifest = JSON.parse(await readFile(path.join(directory, manifestName), 'utf8'));
	if (manifest.schema !== schema || manifest.snapshotId !== snapshotId) {
		throw new Error('snapshot_manifest_invalid');
	}
	const files = await listFileEvidence(directory);
	if (
		sha256(canonical(files)) !== manifest.filesSha256 ||
		canonical(files) !== canonical(manifest.files)
	) {
		throw new Error('snapshot_integrity_failed');
	}
	return { ok: true, operation: 'verify', snapshotId, snapshotPath: directory, manifest };
}

async function rollback(snapshotId, apply) {
	const verified = await verify(snapshotId);
	if (!apply) {
		return {
			ok: true,
			operation: 'rollback',
			dryRun: true,
			snapshotId,
			message: 'Integrity verified. Re-run with --apply after stopping the sidecar.'
		};
	}
	if (process.env.MEDIA_STUDIO_MAINTENANCE_OFFLINE !== '1') {
		throw new Error('rollback_requires_offline_confirmation');
	}
	if (await pathExists(sidecarStatePath)) {
		throw new Error('sidecar_must_be_stopped');
	}
	const safety = await snapshot('pre-rollback');
	const parent = path.dirname(dataDir);
	const stage = path.join(parent, `.restore-${randomUUID()}`);
	const backup = path.join(parent, `.pre-rollback-${randomUUID()}`);
	await mkdir(stage, { recursive: true, mode: 0o700 });
	try {
		await copyTree(verified.snapshotPath, stage);
		await rm(path.join(stage, manifestName), { force: true });
		await rename(dataDir, backup);
		try {
			await rename(stage, dataDir);
		} catch (error) {
			await rename(backup, dataDir);
			throw error;
		}
		return {
			ok: true,
			operation: 'rollback',
			dryRun: false,
			snapshotId,
			safetySnapshotId: safety.snapshotId,
			previousDataPath: backup
		};
	} catch (error) {
		await rm(stage, { recursive: true, force: true });
		throw error;
	}
}

const command = process.argv[2] ?? 'help';
let result;
if (command === 'snapshot') result = await snapshot(process.argv[3] ?? 'manual');
else if (command === 'verify') result = await verify(process.argv[3] ?? '');
else if (command === 'prepare-upgrade') result = await snapshot('pre-upgrade');
else if (command === 'prepare-uninstall') result = await snapshot('pre-uninstall');
else if (command === 'rollback') {
	result = await rollback(process.argv[3] ?? '', process.argv.includes('--apply'));
} else {
	throw new Error(
		'Usage: sidecar-maintenance.mjs snapshot [label] | verify <snapshot-id> | prepare-upgrade | prepare-uninstall | rollback <snapshot-id> [--apply]'
	);
}
console.log(JSON.stringify(result));
