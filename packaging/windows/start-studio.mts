// SPDX-License-Identifier: MIT
// Run before adapter-node snapshots its environment. Keep writable state outside Program Files.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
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
const intake = join(data, 'intake');
const artifacts = join(data, 'artifacts');
mkdirSync(data, { recursive: true });
if (!selected) {
	mkdirSync(intake, { recursive: true });
	mkdirSync(artifacts, { recursive: true });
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
	MEDIA_STUDIO_FONT_DIR: existsSync(join(runtime, 'build', 'client', 'fonts'))
		? join(runtime, 'build', 'client', 'fonts')
		: join(runtime, 'static', 'fonts'),
	MEDIA_STUDIO_INTAKE_ROOT: intake,
	MEDIA_STUDIO_INCOMING_ROOT: intake,
	MEDIA_STUDIO_ARTIFACT_ROOT: artifacts,
	MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([intake, artifacts]),
	MEDIA_STUDIO_CURATION_ROOTS_JSON: JSON.stringify([intake]),
	...selected
});
await import(pathToFileURL(join(runtime, 'build', 'index.js')).href);
