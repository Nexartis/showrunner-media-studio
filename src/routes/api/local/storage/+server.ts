// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { invalidateExternalDriveCache } from '$lib/server/show-compiler/external-drive';
import { getDataStoreManager } from '$lib/server/data-store-manager';
import {
	addOrUpdateStorageLocation,
	discoverMountedVolumesAsync,
	listStorageLocationStatusesAsync,
	openMacPrivacyFilesSettings,
	openNativeSmbConnectDialog,
	readMountTableAsync,
	removeStorageLocationById,
	STORAGE_ROLE_CATALOG,
	updateStorageLocationById,
	type StorageKind,
	type StorageRole
} from '$lib/server/storage-locations';
import { selectWorkingStorage, workingStorageStatus } from '$lib/server/working-storage';
import { localApiError, requireLocalOperator } from '../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

async function storageStateResponse(extra: Record<string, unknown> = {}, status = 200) {
	const mounts = await readMountTableAsync();
	const [locations, discoveredVolumes, workingStorage] = await Promise.all([
		listStorageLocationStatusesAsync(mounts),
		discoverMountedVolumesAsync(mounts),
		workingStorageStatus(mounts)
	]);
	return json(
		{
			ok: true,
			...extra,
			workingStorage,
			locations,
			discoveredVolumes,
			rolesCatalog: STORAGE_ROLE_CATALOG
		},
		{ status, headers: NO_STORE }
	);
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalOperator(event);
	if (context instanceof Response) return context;
	return storageStateResponse();
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalOperator(event);
	if (context instanceof Response) return context;

	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}

	const action = typeof body.action === 'string' ? body.action.trim() : 'add';

	if (action === 'set_working_storage') {
		if (typeof body.id !== 'string' || !body.id.trim())
			return localApiError('storage_id_required', 400, 'Select a storage location.');
		try {
			await selectWorkingStorage(body.id.trim());
			return storageStateResponse();
		} catch (error) {
			return localApiError(
				'working_storage_unavailable',
				409,
				error instanceof Error ? error.message : 'Cannot use this location.'
			);
		}
	}

	if (action === 'add') {
		const pathVal = typeof body.path === 'string' ? body.path : '';
		const res = addOrUpdateStorageLocation({
			id: typeof body.id === 'string' ? body.id : undefined,
			label: typeof body.label === 'string' ? body.label : undefined,
			path: pathVal,
			kind: typeof body.kind === 'string' ? (body.kind as StorageKind) : undefined,
			smbUrl: typeof body.smbUrl === 'string' ? body.smbUrl : null,
			roles: Array.isArray(body.roles) ? (body.roles as StorageRole[]) : undefined,
			enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
			maxScanDepth: typeof body.maxScanDepth === 'number' ? body.maxScanDepth : undefined
		});
		if (!res.ok) return localApiError('storage_invalid', 400, res.error);
		invalidateExternalDriveCache();
		return storageStateResponse({ locationId: res.location.id });
	}

	if (action === 'update') {
		const id = typeof body.id === 'string' ? body.id.trim() : '';
		if (!id) return localApiError('storage_id_required', 400, 'Storage id is required.');
		const res = updateStorageLocationById(id, {
			...(typeof body.label === 'string' ? { label: body.label } : {}),
			...(typeof body.kind === 'string' ? { kind: body.kind as StorageKind } : {}),
			...(body.smbUrl !== undefined
				? { smbUrl: typeof body.smbUrl === 'string' ? body.smbUrl : null }
				: {}),
			...(Array.isArray(body.roles) ? { roles: body.roles as StorageRole[] } : {}),
			...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
			...(typeof body.maxScanDepth === 'number' ? { maxScanDepth: body.maxScanDepth } : {})
		});
		if (!res.ok) return localApiError('storage_update_failed', 400, res.error);
		invalidateExternalDriveCache();
		return storageStateResponse({ locationId: res.location.id });
	}

	if (action === 'remove') {
		const id = typeof body.id === 'string' ? body.id.trim() : '';
		if (!id) return localApiError('storage_id_required', 400, 'Storage id is required.');
		const res = removeStorageLocationById(id);
		if (res.error) return localApiError('working_storage_in_use', 409, res.error);
		invalidateExternalDriveCache();
		return storageStateResponse({ removed: res.removed });
	}

	if (action === 'reconnect') {
		const id = typeof body.id === 'string' ? body.id.trim() : '';
		if (!id) return localApiError('storage_id_required', 400, 'Storage id is required.');
		const res = await getDataStoreManager().reconnectNow(id, { userInitiated: true });
		invalidateExternalDriveCache();
		return storageStateResponse(
			{ ok: res.ok, message: res.message, snapshot: res.snapshot },
			res.ok ? 200 : 502
		);
	}

	if (action === 'open_smb_dialog') {
		const target =
			typeof body.host === 'string'
				? body.host
				: typeof body.smbUrl === 'string'
					? body.smbUrl
					: '';
		const res = await openNativeSmbConnectDialog(target);
		return json(res, { status: res.ok ? 200 : 400, headers: NO_STORE });
	}

	if (action === 'open_privacy_settings') {
		const res = await openMacPrivacyFilesSettings();
		return json(res, { status: res.ok ? 200 : 400, headers: NO_STORE });
	}

	return localApiError('invalid_action', 400, `Unknown storage action: ${action}`);
};
