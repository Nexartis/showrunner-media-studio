// SPDX-License-Identifier: MIT
// Shared by the desktop launcher and the local settings API. No Studio dependencies here.
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const WORKING_STORAGE_FILE = 'working-storage.json';
export const WORKING_STORAGE_MARKER = '.studio-workspace-id';

export function workstationStateDir(
	mediaDir: string,
	localRoot = process.env.MEDIA_STUDIO_LOCAL_STATE_ROOT
): string {
	return localRoot ? resolve(localRoot) : dirname(resolve(mediaDir));
}

export interface WorkingStorage {
	schema: 'studio-working-storage/v1';
	locationId: string;
	volume: string;
	workspace: string;
	identity: string;
}

export function parseWorkingStorage(raw: string): WorkingStorage {
	const plan = JSON.parse(raw) as WorkingStorage;
	if (
		plan?.schema !== 'studio-working-storage/v1' ||
		typeof plan.locationId !== 'string' ||
		!plan.locationId.trim() ||
		typeof plan.volume !== 'string' ||
		!isAbsolute(plan.volume) ||
		plan.volume.includes('\0') ||
		resolve(plan.volume) !== plan.volume ||
		typeof plan.workspace !== 'string' ||
		!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(plan.workspace) ||
		typeof plan.identity !== 'string' ||
		!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(plan.identity)
	)
		throw new Error(
			'Invalid working storage configuration. Restore the workstation settings before relaunching.'
		);
	return plan;
}

export function workingDirectory(plan: WorkingStorage): string {
	return join(plan.volume, 'Showrunner-Media-Studio', plan.workspace);
}

/** Applied last, before SvelteKit snapshots the environment or any queue opens. */
export function workingStorageEnv(dataDir: string, plan: WorkingStorage): Record<string, string> {
	const root = workingDirectory(plan);
	const intake = join(root, 'intake');
	const artifacts = join(root, 'artifacts');
	return {
		MEDIA_STUDIO_WORKING_STORAGE: JSON.stringify(plan),
		MEDIA_STUDIO_LOCAL_STATE_ROOT: dataDir,
		MEDIA_STUDIO_INTAKE_ROOT: intake,
		MEDIA_STUDIO_INCOMING_ROOT: intake,
		MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([intake, artifacts]),
		MEDIA_STUDIO_CURATION_ROOTS_JSON: JSON.stringify([intake]),
		MEDIA_STUDIO_ARTIFACT_ROOT: artifacts,
		DJ_SETS_OUT: join(artifacts, 'dj-sets-drafts-v2'),
		MEDIA_STUDIO_STORAGE_CONFIG_PATH: join(dataDir, 'storage-locations.json'),
		MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH: join(dataDir, 'showrunner-autopilot.json'),
		MEDIA_STUDIO_SIGNAL_ROOT: join(root, 'signal'),
		MEDIA_STUDIO_SIGNAL_DB_PATH: join(dataDir, 'signal', 'signal.sqlite'),
		MEDIA_STUDIO_SIGNAL_CONFIG_PATH: join(dataDir, 'signal-config.json')
	};
}
