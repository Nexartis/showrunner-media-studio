// SPDX-License-Identifier: MIT
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
	copyFile,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	stat
} from 'node:fs/promises';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoDataDir = path.join(root, '.media-studio');
const linuxXdgDataDir = path.join(
	process.env.XDG_DATA_HOME?.trim() || path.join(homedir(), '.local', 'share'),
	'showrunner-mediastudio',
	'data'
);
const useLinuxXdgDefaults =
	process.platform === 'linux' &&
	!process.env.MEDIA_STUDIO_DATA_DIR &&
	!existsSync(repoDataDir) &&
	existsSync(linuxXdgDataDir);
const dataDir = path.resolve(
	process.env.MEDIA_STUDIO_DATA_DIR ?? (useLinuxXdgDefaults ? linuxXdgDataDir : repoDataDir)
);
const snapshotDir = path.resolve(
	process.env.MEDIA_STUDIO_SNAPSHOT_DIR ?? path.join(root, '.sidecar', 'wip-snapshots')
);
const recoveryDir = path.resolve(
	process.env.MEDIA_STUDIO_RECOVERY_DIR ??
		path.join(homedir(), '.media-studio-recovery', 'musicvideoshow-media-studio')
);
const sidecarStatePath = path.resolve(
	process.env.MEDIA_STUDIO_SIDECAR_STATE_PATH ?? path.join(root, '.sidecar', 'state.json')
);
const desktopLockPath = path.join(dataDir, 'media-studio-desktop.lock.json');
const maintenanceLockPath = path.join(path.dirname(dataDir), '.media-studio-maintenance.lock');
const operationDir = path.join(snapshotDir, '.operations');
const host = process.env.MEDIA_STUDIO_HOST ?? '127.0.0.1';
const port = Number(process.env.MEDIA_STUDIO_PORT ?? (useLinuxXdgDefaults ? 5191 : 5176));
const manifestName = 'snapshot-manifest.json';
const schema = 'media-studio-wip-snapshot/v2';
const receiptSchema = 'media-studio-maintenance-receipt/v1';

if (
	dataDir === path.parse(dataDir).root ||
	dataDir === path.resolve(homedir()) ||
	dataDir === root ||
	snapshotDir === dataDir ||
	snapshotDir.startsWith(`${dataDir}${path.sep}`) ||
	recoveryDir === dataDir ||
	recoveryDir.startsWith(`${dataDir}${path.sep}`)
)
	throw new Error('maintenance_path_scope_invalid');
if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
	throw new Error('maintenance_port_invalid');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
function safeSegment(value, errorClass, maximum = 96) {
	if (!new RegExp(`^[a-z0-9][a-z0-9-]{0,${maximum - 1}}$`).test(value)) throw new Error(errorClass);
	return value;
}
const safeLabel = (value) => safeSegment(value, 'snapshot_label_invalid', 49);
const safeSnapshotId = (value) => safeSegment(value, 'snapshot_id_invalid', 121);
const safeOperationId = (value) => safeSegment(value, 'maintenance_operation_id_invalid', 81);

function canonical(value) {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
	return `{${Object.entries(value)
		.sort(([a], [b]) => a.localeCompare(b))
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
const readJson = async (target) => JSON.parse(await readFile(target, 'utf8'));

async function writeJsonAtomic(target, value) {
	await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
	const stage = `${target}.stage-${process.pid}`;
	await rm(stage, { force: true });
	try {
		const handle = await open(stage, 'wx', 0o600);
		try {
			await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
			await handle.sync();
		} finally {
			await handle.close();
		}
		await rename(stage, target);
		const directory = await open(path.dirname(target), 'r');
		try {
			await directory.sync();
		} finally {
			await directory.close();
		}
	} finally {
		await rm(stage, { force: true });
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
		} else throw new Error(`snapshot_special_file_refused:${childRelative}`);
	}
}

async function listFileEvidence(directory, relative = '') {
	const evidence = [];
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
		if (
			childRelative === manifestName ||
			childRelative === 'control-plane.db-wal' ||
			childRelative === 'control-plane.db-shm'
		)
			continue;
		const childPath = path.join(directory, entry.name);
		if (entry.isDirectory()) evidence.push(...(await listFileEvidence(childPath, childRelative)));
		else if (entry.isFile()) {
			const bytes = await readFile(childPath);
			evidence.push({ path: childRelative, sha256: sha256(bytes), byteLength: bytes.byteLength });
		} else throw new Error(`snapshot_special_file_refused:${childRelative}`);
	}
	return evidence.sort((a, b) => a.path.localeCompare(b.path));
}

async function sourceDataSha256() {
	const evidence = (await listFileEvidence(dataDir)).filter(
		(item) => item.path !== 'control-plane.db'
	);
	const sourceDatabase = path.join(dataDir, 'control-plane.db');
	if (await pathExists(sourceDatabase)) {
		const stage = path.join(
			path.dirname(dataDir),
			`.media-studio-db-fingerprint-${process.pid}.db`
		);
		await rm(stage, { force: true });
		const database = new Database(sourceDatabase, {
			readonly: true,
			fileMustExist: true,
			timeout: 8_000
		});
		try {
			database.pragma('busy_timeout = 8000');
			await database.backup(stage);
			const bytes = await readFile(stage);
			evidence.push({
				path: 'control-plane.db',
				sha256: sha256(bytes),
				byteLength: bytes.byteLength
			});
		} finally {
			database.close();
			await rm(stage, { force: true });
		}
	}
	return sha256(canonical(evidence.sort((a, b) => a.path.localeCompare(b.path))));
}

async function applicationEvidence() {
	const packageBytes = await readFile(path.join(root, 'package.json'));
	const lockBytes = await readFile(path.join(root, 'pnpm-lock.yaml'));
	const packageManifest = JSON.parse(packageBytes.toString('utf8'));
	let buildId = process.env.MEDIA_STUDIO_BUILD_ID?.trim();
	const attestedSourceTreeSha256 = process.env.MEDIA_STUDIO_SOURCE_TREE_SHA256?.trim();
	let worktreeStatus = '';
	let sourceTreeSha256 = attestedSourceTreeSha256;
	let sourceMode = attestedSourceTreeSha256 ? 'attested-package' : 'git-tree';
	if (attestedSourceTreeSha256 && !/^[a-f0-9]{64}$/u.test(attestedSourceTreeSha256)) {
		throw new Error('application_source_tree_evidence_invalid');
	}
	try {
		buildId ??= execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
		worktreeStatus = execFileSync('git', ['status', '--porcelain=v1'], {
			cwd: root,
			encoding: 'utf8'
		});
		if (!attestedSourceTreeSha256) {
			if (worktreeStatus.length > 0) throw new Error('application_source_tree_dirty');
			sourceTreeSha256 = sha256(
				execFileSync('git', ['archive', '--format=tar', 'HEAD'], {
					cwd: root,
					maxBuffer: 256 * 1024 * 1024
				})
			);
		}
	} catch (error) {
		if (error?.message === 'application_source_tree_dirty') throw error;
		if (!buildId || !attestedSourceTreeSha256)
			throw new Error('application_build_evidence_unavailable', { cause: error });
	}
	if (!/^[A-Za-z0-9._-]{7,128}$/.test(buildId))
		throw new Error('application_build_evidence_invalid');
	if (!sourceTreeSha256 || !/^[a-f0-9]{64}$/u.test(sourceTreeSha256))
		throw new Error('application_source_tree_evidence_invalid');
	return {
		packageName: String(packageManifest.name),
		packageVersion: String(packageManifest.version),
		buildId,
		packageJsonSha256: sha256(packageBytes),
		lockfileSha256: sha256(lockBytes),
		sourceMode,
		sourceTreeSha256,
		worktreeClean: sourceMode === 'attested-package' || worktreeStatus.length === 0,
		worktreeStatusSha256: sha256(worktreeStatus)
	};
}

function databaseEvidence(databasePath, snapshotDataPath, sourceDataPath) {
	if (!databasePath) return null;
	const database = new Database(databasePath, {
		readonly: true,
		fileMustExist: true,
		timeout: 8_000
	});
	try {
		database.pragma('busy_timeout = 8000');
		const integrity = database.pragma('integrity_check').map((row) => Object.values(row)[0]);
		if (integrity.length !== 1 || integrity[0] !== 'ok')
			throw new Error('snapshot_database_invalid');
		if (database.pragma('foreign_key_check').length > 0)
			throw new Error('snapshot_database_foreign_key_violation');
		const exists = database
			.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
			.get();
		const migrations = exists
			? database
					.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version')
					.all()
			: [];
		const custody = [];
		for (const table of ['fixture_media_artifacts', 'reference_assets', 'custody_artifacts']) {
			const tableExists = database
				.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
				.get(table);
			if (!tableExists) continue;
			for (const row of database
				.prepare(`SELECT id, private_locator, sha256, byte_length FROM ${table} ORDER BY id`)
				.all()) {
				const locator = path.resolve(String(row.private_locator));
				if (locator !== sourceDataPath && !locator.startsWith(`${sourceDataPath}${path.sep}`))
					throw new Error('snapshot_custody_locator_invalid');
				const relative = path.relative(sourceDataPath, locator);
				const bytes = readFileSync(path.join(snapshotDataPath, relative));
				if (bytes.byteLength !== Number(row.byte_length) || sha256(bytes) !== String(row.sha256))
					throw new Error('snapshot_custody_evidence_mismatch');
				custody.push({
					table,
					id: String(row.id),
					path: relative,
					sha256: String(row.sha256),
					byteLength: Number(row.byte_length)
				});
			}
		}
		return {
			integrity: 'ok',
			foreignKeyViolations: 0,
			migrations,
			migrationsSha256: sha256(canonical(migrations)),
			maxMigration: migrations.at(-1)?.version ?? 0,
			custody,
			custodySha256: sha256(canonical(custody))
		};
	} finally {
		database.close();
	}
}

function pidAlive(pid) {
	if (!Number.isSafeInteger(pid) || pid < 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error?.code === 'EPERM';
	}
}
function portOpen(targetPort = port) {
	return new Promise((resolve) => {
		const socket = net.createConnection({ host, port: targetPort });
		socket.setTimeout(400);
		socket.once('connect', () => {
			socket.destroy();
			resolve(true);
		});
		socket.once('timeout', () => {
			socket.destroy();
			resolve(false);
		});
		socket.once('error', () => resolve(false));
	});
}
async function assertOffline() {
	if (process.env.MEDIA_STUDIO_MAINTENANCE_OFFLINE !== '1')
		throw new Error('maintenance_requires_offline_confirmation');
	if (await pathExists(sidecarStatePath)) {
		let state;
		try {
			state = await readJson(sidecarStatePath);
		} catch {
			throw new Error('sidecar_state_invalid');
		}
		if (pidAlive(Number(state.pid))) throw new Error('sidecar_must_be_stopped');
		await rm(sidecarStatePath, { force: true });
	}
	if (await pathExists(desktopLockPath)) {
		let desktopLock;
		try {
			desktopLock = await readJson(desktopLockPath);
		} catch {
			desktopLock = null;
		}
		if (desktopLock && pidAlive(Number(desktopLock.pid))) {
			throw new Error('sidecar_must_be_stopped');
		}
	}
	if (await portOpen(port)) throw new Error('sidecar_port_must_be_stopped');
	if (useLinuxXdgDefaults && port !== 5191 && (await portOpen(5191))) {
		throw new Error('sidecar_port_must_be_stopped');
	}
}

async function withMaintenanceLock(work) {
	await mkdir(path.dirname(maintenanceLockPath), { recursive: true, mode: 0o700 });
	let lock;
	try {
		lock = await open(maintenanceLockPath, 'wx', 0o600);
		await lock.writeFile(
			`${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`
		);
		await lock.sync();
	} catch (error) {
		if (error?.code === 'EEXIST') {
			let stale;
			try {
				const owner = await readJson(maintenanceLockPath);
				stale = !pidAlive(Number(owner.pid));
			} catch {
				stale = false;
			}
			if (!stale) throw new Error('maintenance_operation_in_progress', { cause: error });
			await rm(maintenanceLockPath, { force: true });
			lock = await open(maintenanceLockPath, 'wx', 0o600);
			await lock.writeFile(
				`${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString(), recoveredStaleLock: true })}\n`
			);
			await lock.sync();
		} else throw error;
	}
	try {
		return await work();
	} finally {
		await lock.close();
		await rm(maintenanceLockPath, { force: true });
	}
}

const operationPath = (operationId, directory = operationDir) =>
	path.join(directory, `${safeOperationId(operationId)}.json`);
async function readReceipt(operationId, directory = operationDir) {
	const target = operationPath(operationId, directory);
	return (await pathExists(target)) ? readJson(target) : null;
}
async function writeReceipt(operationId, receipt, directory = operationDir) {
	const target = operationPath(operationId, directory);
	if (await pathExists(target)) throw new Error('maintenance_operation_receipt_conflict');
	await writeJsonAtomic(target, receipt);
}
const defaultOperationId = (label, application, dataDigest) =>
	safeOperationId(
		`${label}-${application.buildId.toLowerCase().slice(0, 12)}-${dataDigest.slice(0, 12)}`
	);

function sameApplicationEvidence(current, required) {
	return (
		current.buildId === required.buildId &&
		current.packageVersion === required.packageVersion &&
		current.packageJsonSha256 === required.packageJsonSha256 &&
		current.lockfileSha256 === required.lockfileSha256 &&
		current.sourceMode === required.sourceMode &&
		current.sourceTreeSha256 === required.sourceTreeSha256 &&
		current.worktreeClean === true &&
		required.worktreeClean === true
	);
}

const journalPath = (operationId, directory = operationDir) =>
	path.join(directory, `.journal-${safeOperationId(operationId)}.json`);
async function readJournal(operationId, directory = operationDir) {
	const target = journalPath(operationId, directory);
	return (await pathExists(target)) ? readJson(target) : null;
}
async function writeJournal(operationId, value, directory = operationDir) {
	await writeJsonAtomic(journalPath(operationId, directory), {
		schema: 'media-studio-maintenance-journal/v1',
		operationId,
		...value,
		updatedAt: new Date().toISOString()
	});
}
async function clearJournal(operationId, directory = operationDir) {
	await rm(journalPath(operationId, directory), { force: true });
}

function snapshotReceipt(manifest, destination) {
	return {
		schema: receiptSchema,
		ok: true,
		operation: 'snapshot',
		operationId: manifest.operationId,
		label: manifest.label,
		snapshotId: manifest.snapshotId,
		snapshotPath: destination,
		application: manifest.application,
		sourceDataSha256: manifest.sourceDataSha256,
		resourceDispositions: [
			{ resource: dataDir, disposition: 'retained-active' },
			{ resource: destination, disposition: 'retained-versioned-snapshot' }
		],
		completedAt: new Date().toISOString()
	};
}

async function verifySnapshotAt(directory, snapshotId) {
	const manifest = await readJson(path.join(directory, manifestName));
	if (
		manifest.schema !== schema ||
		manifest.snapshotId !== snapshotId ||
		!manifest.application?.buildId ||
		!manifest.application?.lockfileSha256
	)
		throw new Error('snapshot_manifest_invalid');
	const files = await listFileEvidence(directory);
	if (
		sha256(canonical(files)) !== manifest.filesSha256 ||
		canonical(files) !== canonical(manifest.files)
	)
		throw new Error('snapshot_integrity_failed');
	const databasePath = path.join(directory, 'control-plane.db');
	const sourceDataPath = path.resolve(manifest.sourceDataPath ?? dataDir);
	const evidence = (await pathExists(databasePath))
		? databaseEvidence(databasePath, directory, sourceDataPath)
		: null;
	if (canonical(evidence) !== canonical(manifest.database))
		throw new Error('snapshot_database_evidence_mismatch');
	return { ok: true, operation: 'verify', snapshotId, snapshotPath: directory, manifest };
}
const verify = async (snapshotId) => {
	snapshotId = safeSnapshotId(snapshotId);
	return verifySnapshotAt(path.join(snapshotDir, snapshotId), snapshotId);
};

async function snapshot(label, requestedOperationId) {
	label = safeLabel(label);
	if (!(await pathExists(dataDir))) throw new Error('media_studio_data_missing');
	const application = await applicationEvidence();
	const sourceDataDigest = await sourceDataSha256();
	const operationId = safeOperationId(
		requestedOperationId || defaultOperationId(label, application, sourceDataDigest)
	);
	const existing = await readReceipt(operationId);
	if (existing) {
		if (existing.operation !== 'snapshot' || existing.label !== label)
			throw new Error('maintenance_operation_id_conflict');
		if (existing.sourceDataSha256 !== sourceDataDigest)
			throw new Error('maintenance_operation_replay_state_mismatch');
		const verified = await verify(existing.snapshotId);
		return { ...existing, manifest: verified.manifest, idempotentReplay: true };
	}
	const snapshotId = safeSnapshotId(`snapshot-${operationId}`);
	const stage = path.join(snapshotDir, `.stage-${snapshotId}`);
	const destination = path.join(snapshotDir, snapshotId);
	if (await pathExists(destination)) {
		const recovered = await verifySnapshotAt(destination, snapshotId);
		const manifest = recovered.manifest;
		if (
			manifest.operationId !== operationId ||
			manifest.label !== label ||
			manifest.sourceDataSha256 !== sourceDataDigest ||
			!sameApplicationEvidence(application, manifest.application)
		) {
			throw new Error('snapshot_without_receipt_conflict');
		}
		const receipt = snapshotReceipt(manifest, destination);
		await writeReceipt(operationId, receipt);
		return { ...receipt, manifest, idempotentReplay: true, recoveredInterruptedOperation: true };
	}
	await mkdir(snapshotDir, { recursive: true, mode: 0o700 });
	await rm(stage, { recursive: true, force: true });
	await mkdir(stage, { recursive: true, mode: 0o700 });
	try {
		await copyTree(dataDir, stage);
		const sourceDatabase = path.join(dataDir, 'control-plane.db');
		if (await pathExists(sourceDatabase)) {
			await rm(path.join(stage, 'control-plane.db'), { force: true });
			const database = new Database(sourceDatabase, {
				readonly: true,
				fileMustExist: true,
				timeout: 8_000
			});
			try {
				database.pragma('busy_timeout = 8000');
				await database.backup(path.join(stage, 'control-plane.db'));
			} finally {
				database.close();
			}
		}
		const files = await listFileEvidence(stage);
		const filesSha256 = sha256(canonical(files));
		if (filesSha256 !== sourceDataDigest || (await sourceDataSha256()) !== sourceDataDigest) {
			throw new Error('snapshot_source_changed_during_capture');
		}
		const databasePath = path.join(stage, 'control-plane.db');
		const manifest = {
			schema,
			snapshotId,
			operationId,
			label,
			createdAt: new Date().toISOString(),
			sourceDataPath: dataDir,
			application,
			sourceDataSha256: sourceDataDigest,
			database: (await pathExists(databasePath))
				? databaseEvidence(databasePath, stage, dataDir)
				: null,
			files,
			filesSha256
		};
		await writeJsonAtomic(path.join(stage, manifestName), manifest);
		await rename(stage, destination);
		await verifySnapshotAt(destination, snapshotId);
		const receipt = snapshotReceipt(manifest, destination);
		await writeReceipt(operationId, receipt);
		return { ...receipt, manifest };
	} catch (error) {
		await rm(stage, { recursive: true, force: true });
		throw error;
	}
}

async function copySnapshotToRecovery(verified, operationId) {
	const parent = path.join(recoveryDir, 'snapshots');
	const destination = path.join(parent, verified.snapshotId);
	if (await pathExists(destination)) {
		await verifySnapshotAt(destination, verified.snapshotId);
		return destination;
	}
	const stage = path.join(parent, `.stage-${operationId}`);
	await mkdir(parent, { recursive: true, mode: 0o700 });
	await rm(stage, { recursive: true, force: true });
	await mkdir(stage, { recursive: true, mode: 0o700 });
	try {
		await copyTree(verified.snapshotPath, stage);
		await copyFile(path.join(verified.snapshotPath, manifestName), path.join(stage, manifestName));
		await verifySnapshotAt(stage, verified.snapshotId);
		await rename(stage, destination);
		return destination;
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

async function prepareUninstall(requestedOperationId) {
	const application = await applicationEvidence();
	const sourceDataDigest = await sourceDataSha256();
	const operationId = safeOperationId(
		requestedOperationId || defaultOperationId('pre-uninstall', application, sourceDataDigest)
	);
	const externalOperations = path.join(recoveryDir, '.operations');
	const existing = await readReceipt(operationId, externalOperations);
	if (existing) {
		if (
			existing.sourceDataSha256 !== sourceDataDigest ||
			!sameApplicationEvidence(application, existing.application)
		) {
			throw new Error('maintenance_operation_replay_state_mismatch');
		}
		await verifySnapshotAt(existing.durableSnapshotPath, existing.snapshotId);
		return { ...existing, idempotentReplay: true };
	}
	const local = await snapshot('pre-uninstall', operationId);
	const durableSnapshotPath = await copySnapshotToRecovery(
		await verify(local.snapshotId),
		operationId
	);
	const receipt = {
		schema: receiptSchema,
		ok: true,
		operation: 'prepare-package-uninstall',
		operationId,
		snapshotId: local.snapshotId,
		durableSnapshotPath,
		application: local.application,
		sourceDataSha256: local.sourceDataSha256,
		resourceDispositions: [
			{ resource: dataDir, disposition: 'retained-active' },
			{ resource: durableSnapshotPath, disposition: 'retained-outside-installation-root' }
		],
		completedAt: new Date().toISOString()
	};
	await writeReceipt(operationId, receipt, externalOperations);
	return receipt;
}

async function dataMatchesSnapshot(directory, manifest) {
	return (
		(await pathExists(directory)) &&
		canonical(await listFileEvidence(directory)) === canonical(manifest.files)
	);
}

function rollbackReceipt(input) {
	return {
		schema: receiptSchema,
		ok: true,
		operation: 'rollback-data',
		operationId: input.operationId,
		dryRun: false,
		snapshotId: input.verified.snapshotId,
		safetySnapshotId: input.safety.snapshotId,
		previousDataPath: input.previousDataPath,
		requiredApplication: input.verified.manifest.application,
		applicationDisposition: 'restore-with-package-manager-or-vcs-before-restart',
		resourceDispositions: [
			{ resource: dataDir, disposition: 'restored-from-snapshot' },
			{ resource: input.previousDataPath, disposition: 'retained-displaced-data' },
			{ resource: input.safety.snapshotPath, disposition: 'retained-pre-rollback-safety' },
			{ resource: root, disposition: 'not-mutated-requires-recorded-build' }
		],
		completedAt: new Date().toISOString()
	};
}

async function rollbackData(snapshotId, apply, requestedOperationId) {
	const verified = await verify(snapshotId);
	if (!apply)
		return {
			ok: true,
			operation: 'rollback-data',
			dryRun: true,
			snapshotId,
			requiredApplication: verified.manifest.application,
			applicationDisposition: 'restore-with-package-manager-or-vcs-before-restart',
			message:
				'Data integrity and version evidence verified. Restore the required application build, then re-run with --apply while offline.'
		};
	await assertOffline();
	const currentApplication = await applicationEvidence();
	if (!sameApplicationEvidence(currentApplication, verified.manifest.application))
		throw new Error('rollback_application_version_mismatch');
	const operationId = safeOperationId(
		requestedOperationId || `rollback-${snapshotId.slice(0, 71)}`
	);
	const safetyOperationId = safeOperationId(`${operationId}-safety`);
	const stage = path.join(path.dirname(dataDir), `.restore-${operationId}`);
	const previousDataPath = path.join(recoveryDir, 'displaced-data', operationId);
	const existing = await readReceipt(operationId);
	if (existing) {
		if (existing.operation !== 'rollback-data' || existing.snapshotId !== snapshotId)
			throw new Error('maintenance_operation_id_conflict');
		if (!(await dataMatchesSnapshot(dataDir, verified.manifest)))
			throw new Error('maintenance_operation_replay_state_mismatch');
		await clearJournal(operationId);
		return { ...existing, idempotentReplay: true };
	}
	const interrupted = await readJournal(operationId);
	if (interrupted) {
		if (
			interrupted.operation !== 'rollback-data' ||
			interrupted.snapshotId !== snapshotId ||
			interrupted.previousDataPath !== previousDataPath
		) {
			throw new Error('maintenance_operation_journal_conflict');
		}
		if (
			(await pathExists(previousDataPath)) &&
			(await dataMatchesSnapshot(dataDir, verified.manifest))
		) {
			const safetyReceipt = await readReceipt(safetyOperationId);
			if (!safetyReceipt || safetyReceipt.operation !== 'snapshot')
				throw new Error('rollback_safety_snapshot_missing');
			const safety = await verify(safetyReceipt.snapshotId);
			const receipt = rollbackReceipt({
				operationId,
				verified,
				safety: { snapshotId: safety.snapshotId, snapshotPath: safety.snapshotPath },
				previousDataPath
			});
			await writeReceipt(operationId, receipt);
			await clearJournal(operationId);
			return { ...receipt, idempotentReplay: true, recoveredInterruptedOperation: true };
		}
		if ((await pathExists(previousDataPath)) && !(await pathExists(dataDir))) {
			await rename(previousDataPath, dataDir);
			await rm(stage, { recursive: true, force: true });
			await clearJournal(operationId);
		} else if (await pathExists(previousDataPath)) {
			const failedPath = path.join(recoveryDir, 'failed-restores', operationId);
			if (await pathExists(failedPath)) throw new Error('rollback_failed_restore_conflict');
			await mkdir(path.dirname(failedPath), { recursive: true, mode: 0o700 });
			await rename(dataDir, failedPath);
			await rename(previousDataPath, dataDir);
			await clearJournal(operationId);
			throw new Error('rollback_interrupted_state_recovered');
		}
	}
	if (await pathExists(previousDataPath)) throw new Error('rollback_displaced_data_conflict');
	const safety = await snapshot('pre-rollback', safetyOperationId);
	await mkdir(path.dirname(previousDataPath), { recursive: true, mode: 0o700 });
	await rm(stage, { recursive: true, force: true });
	await mkdir(stage, { recursive: true, mode: 0o700 });
	let displaced = false;
	try {
		await copyTree(verified.snapshotPath, stage);
		await rm(path.join(stage, manifestName), { force: true });
		await writeJournal(operationId, {
			operation: 'rollback-data',
			phase: 'prepared',
			snapshotId,
			safetySnapshotId: safety.snapshotId,
			previousDataPath,
			stage
		});
		await rename(dataDir, previousDataPath);
		displaced = true;
		await writeJournal(operationId, {
			operation: 'rollback-data',
			phase: 'displaced',
			snapshotId,
			safetySnapshotId: safety.snapshotId,
			previousDataPath,
			stage
		});
		try {
			await rename(stage, dataDir);
		} catch (error) {
			await rename(previousDataPath, dataDir);
			displaced = false;
			throw error;
		}
		await writeJournal(operationId, {
			operation: 'rollback-data',
			phase: 'promoted',
			snapshotId,
			safetySnapshotId: safety.snapshotId,
			previousDataPath,
			stage
		});
		if (
			process.env.MEDIA_STUDIO_TEST_FAIL_RESTORE_VERIFY === '1' ||
			!(await dataMatchesSnapshot(dataDir, verified.manifest))
		) {
			const failedPath = path.join(recoveryDir, 'failed-restores', operationId);
			await mkdir(path.dirname(failedPath), { recursive: true, mode: 0o700 });
			await rename(dataDir, failedPath);
			await rename(previousDataPath, dataDir);
			displaced = false;
			await clearJournal(operationId);
			throw new Error('rollback_restored_data_mismatch');
		}
		const receipt = rollbackReceipt({ operationId, verified, safety, previousDataPath });
		await writeReceipt(operationId, receipt);
		await clearJournal(operationId);
		return receipt;
	} catch (error) {
		if (displaced && !(await pathExists(dataDir)) && (await pathExists(previousDataPath)))
			await rename(previousDataPath, dataDir);
		throw error;
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

async function retireRuntime(apply, requestedOperationId) {
	await assertOffline();
	const application = await applicationEvidence();
	const sourceAvailable = await pathExists(dataDir);
	const sourceDataDigest = sourceAvailable ? await sourceDataSha256() : '';
	const operationId = safeOperationId(
		requestedOperationId || defaultOperationId('uninstall', application, sourceDataDigest)
	);
	const externalOperations = path.join(recoveryDir, '.operations');
	const receiptId = safeOperationId(`${operationId}-applied`);
	const existing = await readReceipt(receiptId, externalOperations);
	if (existing) {
		const prepared = await readReceipt(operationId, externalOperations);
		if (
			existing.operation !== 'retire-runtime' ||
			existing.operationId !== operationId ||
			!prepared ||
			existing.snapshotId !== prepared.snapshotId ||
			existing.sourceDataSha256 !== prepared.sourceDataSha256 ||
			!(await pathExists(existing.preservedDataPath)) ||
			sourceAvailable
		)
			throw new Error('maintenance_operation_replay_state_mismatch');
		const verified = await verifySnapshotAt(prepared.durableSnapshotPath, prepared.snapshotId);
		if (!(await dataMatchesSnapshot(existing.preservedDataPath, verified.manifest)))
			throw new Error('maintenance_operation_replay_state_mismatch');
		await clearJournal(receiptId, externalOperations);
		return { ...existing, idempotentReplay: true };
	}
	const preservedDataPath = path.join(recoveryDir, 'uninstalled-data', operationId);
	const interrupted = await readJournal(receiptId, externalOperations);
	if (interrupted) {
		if (
			interrupted.operation !== 'retire-runtime' ||
			interrupted.operationId !== receiptId ||
			interrupted.preservedDataPath !== preservedDataPath
		) {
			throw new Error('maintenance_operation_journal_conflict');
		}
		const preservedExists = await pathExists(preservedDataPath);
		const activeExists = await pathExists(dataDir);
		if (!preservedExists && activeExists) {
			await clearJournal(receiptId, externalOperations);
		} else if (!preservedExists || activeExists) {
			throw new Error('maintenance_operation_replay_state_mismatch');
		} else {
			const prepared = await readReceipt(operationId, externalOperations);
			if (!prepared) throw new Error('uninstall_preparation_missing');
			const verified = await verifySnapshotAt(prepared.durableSnapshotPath, prepared.snapshotId);
			if (!(await dataMatchesSnapshot(preservedDataPath, verified.manifest)))
				throw new Error('maintenance_operation_replay_state_mismatch');
			const receipt = retirementReceipt({
				operationId,
				prepared,
				preservedDataPath,
				application: prepared.application
			});
			await writeReceipt(receiptId, receipt, externalOperations);
			await clearJournal(receiptId, externalOperations);
			return { ...receipt, idempotentReplay: true, recoveredInterruptedOperation: true };
		}
	}
	if (!sourceAvailable) throw new Error('media_studio_data_missing');
	const prepared = await prepareUninstall(operationId);
	if (!apply)
		return {
			...prepared,
			operation: 'retire-runtime',
			dryRun: true,
			applicationDisposition: 'remove-with-package-manager-after-runtime-retirement',
			message:
				'Durable recovery verified. Re-run with --apply while offline, then remove application code with the package manager or VCS.'
		};
	if (await pathExists(preservedDataPath)) throw new Error('uninstall_preserved_data_conflict');
	await mkdir(path.dirname(preservedDataPath), { recursive: true, mode: 0o700 });
	await writeJournal(
		receiptId,
		{
			operation: 'retire-runtime',
			phase: 'prepared',
			preparedOperationId: operationId,
			preservedDataPath,
			sourceDataSha256: prepared.sourceDataSha256
		},
		externalOperations
	);
	await rename(dataDir, preservedDataPath);
	await writeJournal(
		receiptId,
		{
			operation: 'retire-runtime',
			phase: 'retired',
			preparedOperationId: operationId,
			preservedDataPath,
			sourceDataSha256: prepared.sourceDataSha256
		},
		externalOperations
	);
	const receipt = retirementReceipt({ operationId, prepared, preservedDataPath, application });
	await writeReceipt(receiptId, receipt, externalOperations);
	await clearJournal(receiptId, externalOperations);
	return receipt;
}

function retirementReceipt(input) {
	return {
		schema: receiptSchema,
		ok: true,
		operation: 'retire-runtime',
		operationId: input.operationId,
		dryRun: false,
		snapshotId: input.prepared.snapshotId,
		durableSnapshotPath: input.prepared.durableSnapshotPath,
		preservedDataPath: input.preservedDataPath,
		application: input.application,
		sourceDataSha256: input.prepared.sourceDataSha256,
		applicationDisposition: 'remove-with-package-manager-after-runtime-retirement',
		resourceDispositions: [
			{ resource: dataDir, disposition: 'removed-from-active-location' },
			{ resource: input.preservedDataPath, disposition: 'retained-recoverable-data' },
			{ resource: input.prepared.durableSnapshotPath, disposition: 'retained-verified-snapshot' },
			{ resource: root, disposition: 'not-mutated-package-manager-owned' }
		],
		completedAt: new Date().toISOString()
	};
}

function option(name) {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
}
const command = process.argv[2] ?? 'help';
const operationId = option('--operation-id');
let result;
if (command === 'verify') result = await verify(process.argv[3] ?? '');
else
	result = await withMaintenanceLock(async () => {
		if (command === 'snapshot') {
			await assertOffline();
			return snapshot(process.argv[3] ?? 'manual', operationId);
		}
		if (command === 'prepare-upgrade') {
			await assertOffline();
			return snapshot('pre-upgrade', operationId);
		}
		if (command === 'prepare-package-uninstall') {
			await assertOffline();
			return prepareUninstall(operationId);
		}
		if (command === 'rollback-data')
			return rollbackData(process.argv[3] ?? '', process.argv.includes('--apply'), operationId);
		if (command === 'retire-runtime')
			return retireRuntime(process.argv.includes('--apply'), operationId);
		throw new Error(
			'Usage: sidecar-maintenance.mjs snapshot [label] | verify <snapshot-id> | prepare-upgrade | prepare-package-uninstall | rollback-data <snapshot-id> [--apply] | retire-runtime [--apply] [--operation-id <id>]'
		);
	});
console.log(JSON.stringify(result));
