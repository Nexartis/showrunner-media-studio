// SPDX-License-Identifier: MIT
// Run before adapter-node snapshots its environment. Keep writable state outside Program Files.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { enableCompileCache } from 'node:module';
import { isAbsolute, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
	parseWorkingStorage,
	workingStorageEnv,
	WORKING_STORAGE_FILE
} from '../../src/lib/server/working-storage-plan.ts';

const data = process.env.MEDIA_STUDIO_DATA_DIR;
const runtime = process.env.MEDIA_STUDIO_RUNTIME_ROOT;
if (!data || !isAbsolute(data) || !runtime || !isAbsolute(runtime)) {
	throw new Error('Studio needs absolute application and data folders.');
}
let selected: Record<string, string> | undefined;
try {
	const raw = readFileSync(join(data, WORKING_STORAGE_FILE), 'utf8');
	selected = workingStorageEnv(data, parseWorkingStorage(raw));
} catch (error) {
	if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const defaultIntake = join(data, 'intake');
const defaultArtifacts = join(data, 'artifacts');
const intake = process.env.MEDIA_STUDIO_INTAKE_ROOT?.trim() || defaultIntake;
const artifacts = process.env.MEDIA_STUDIO_ARTIFACT_ROOT?.trim() || defaultArtifacts;
const modelsDir = join(data, 'models');
const rawCompileCache = process.env.NODE_COMPILE_CACHE?.trim();
const normalizedCompileCache = rawCompileCache
	? posix.normalize(rawCompileCache.replaceAll('\\', '/'))
	: '';
const isPosixTmpPath =
	normalizedCompileCache === '/tmp' || normalizedCompileCache.startsWith('/tmp/');
const nodeCompileCache =
	rawCompileCache && !isPosixTmpPath
		? rawCompileCache
		: join(data, 'cache', 'node-compile-cache');

mkdirSync(data, { recursive: true });
if (!selected) {
	mkdirSync(intake, { recursive: true });
	mkdirSync(artifacts, { recursive: true });
}
mkdirSync(modelsDir, { recursive: true });
mkdirSync(nodeCompileCache, { recursive: true });
if (typeof enableCompileCache === 'function') {
	try {
		enableCompileCache(nodeCompileCache);
	} catch {
		// Best-effort V8 bytecode compile cache activation for the current process.
	}
}
process.chdir(data);
Object.assign(process.env, {
	ENVIRONMENT: 'local',
	MEDIA_STUDIO_RUNTIME: 'local',
	MEDIA_STUDIO_DESKTOP_RUNTIME: '1',
	MEDIA_STUDIO_TENANT_REF: process.env.MEDIA_STUDIO_TENANT_REF || 'local-showrunner',
	MEDIA_STUDIO_DB_PATH: join(data, 'control-plane.db'),
	MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH: join(data, 'showrunner-connection.json'),
	MEDIA_STUDIO_BRANDING_DB_PATH: join(data, 'branding-reviews.db'),
	MEDIA_STUDIO_BRANDING_JOBS_ROOT: join(data, 'branding-jobs'),
	MEDIA_STUDIO_BRANDING_HASH_CACHE: join(data, 'branding-hashes.json'),
	MEDIA_STUDIO_STORAGE_CONFIG_PATH: join(data, 'storage-locations.json'),
	MEDIA_STUDIO_SAFETY_MODEL_DIR: process.env.MEDIA_STUDIO_SAFETY_MODEL_DIR?.trim() || modelsDir,
	MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD: process.env.MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD ?? '1',
	MEDIA_STUDIO_ONNX_MODEL_DIR:
		process.env.MEDIA_STUDIO_ONNX_MODEL_DIR?.trim() || join(modelsDir, 'onnx'),
	NODE_COMPILE_CACHE: nodeCompileCache,
	MEDIA_STUDIO_FONT_DIR: existsSync(join(runtime, 'build', 'client', 'fonts'))
		? join(runtime, 'build', 'client', 'fonts')
		: join(runtime, 'static', 'fonts'),
	MEDIA_STUDIO_INTAKE_ROOT: intake,
	MEDIA_STUDIO_INCOMING_ROOT: process.env.MEDIA_STUDIO_INCOMING_ROOT?.trim() || intake,
	MEDIA_STUDIO_ARTIFACT_ROOT: artifacts,
	MEDIA_STUDIO_SOURCE_ROOTS_JSON:
		process.env.MEDIA_STUDIO_SOURCE_ROOTS_JSON?.trim() || JSON.stringify([intake, artifacts]),
	MEDIA_STUDIO_CURATION_ROOTS_JSON:
		process.env.MEDIA_STUDIO_CURATION_ROOTS_JSON?.trim() || JSON.stringify([intake]),
	...selected
});
await import(pathToFileURL(join(runtime, 'build', 'index.js')).href);
