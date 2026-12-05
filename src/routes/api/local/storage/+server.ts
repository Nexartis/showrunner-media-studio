// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	addOrUpdateStorageLocation,
	discoverMountedVolumesAsync,
	listStorageLocationStatusesAsync,
	openNativeSmbConnectDialog,
	reconnectNasStorageLocation,
	removeStorageLocationById,
	STORAGE_ROLE_CATALOG,
	updateStorageLocationById,
	type StorageKind,
	type StorageRole
} from '$lib/server/storage-locations';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const [locations, discoveredVolumes] = await Promise.all([
		listStorageLocationStatusesAsync(),
		discoverMountedVolumesAsync()
	]);
	return json(
		{
			ok: true,
			locations,
			discoveredVolumes,
			rolesCatalog: STORAGE_ROLE_CATALOG
		},
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}

	const action = typeof body.action === 'string' ? body.action.trim() : 'add';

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
		const [locations, discoveredVolumes] = await Promise.all([
			listStorageLocationStatusesAsync(),
			discoverMountedVolumesAsync()
		]);
		return json(
			{
				ok: true,
				location: res.location,
				locations,
				discoveredVolumes,
				rolesCatalog: STORAGE_ROLE_CATALOG
			},
			{ headers: NO_STORE }
		);
	}

	if (action === 'update') {
		const id = typeof body.id === 'string' ? body.id.trim() : '';
		if (!id) return localApiError('storage_id_required', 400, 'Storage id is required.');
		const res = updateStorageLocationById(id, {
			...(typeof body.label === 'string' ? { label: body.label } : {}),
			...(typeof body.kind === 'string' ? { kind: body.kind as StorageKind } : {}),
			...(body.smbUrl !== undefined ? { smbUrl: typeof body.smbUrl === 'string' ? body.smbUrl : null } : {}),
			...(Array.isArray(body.roles) ? { roles: body.roles as StorageRole[] } : {}),
			...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
			...(typeof body.maxScanDepth === 'number' ? { maxScanDepth: body.maxScanDepth } : {})
		});
		if (!res.ok) return localApiError('storage_update_failed', 400, res.error);
		const [locations, discoveredVolumes] = await Promise.all([
			listStorageLocationStatusesAsync(),
			discoverMountedVolumesAsync()
		]);
		return json(
			{
				ok: true,
				location: res.location,
				locations,
				discoveredVolumes,
				rolesCatalog: STORAGE_ROLE_CATALOG
			},
			{ headers: NO_STORE }
		);
	}

	if (action === 'remove') {
		const id = typeof body.id === 'string' ? body.id.trim() : '';
		if (!id) return localApiError('storage_id_required', 400, 'Storage id is required.');
		const res = removeStorageLocationById(id);
		const [locations, discoveredVolumes] = await Promise.all([
			listStorageLocationStatusesAsync(),
			discoverMountedVolumesAsync()
		]);
		return json(
			{
				ok: true,
				removed: res.removed,
				locations,
				discoveredVolumes,
				rolesCatalog: STORAGE_ROLE_CATALOG
			},
			{ headers: NO_STORE }
		);
	}

	if (action === 'reconnect') {
		const id = typeof body.id === 'string' ? body.id.trim() : '';
		if (!id) return localApiError('storage_id_required', 400, 'Storage id is required.');
		const res = await reconnectNasStorageLocation(id);
		const [locations, discoveredVolumes] = await Promise.all([
			listStorageLocationStatusesAsync(),
			discoverMountedVolumesAsync()
		]);
		return json(
			{
				ok: res.ok,
				message: res.message,
				location: res.location,
				locations,
				discoveredVolumes
			},
			{ status: res.ok ? 200 : 502, headers: NO_STORE }
		);
	}

	if (action === 'open_smb_dialog') {
		const target = typeof body.host === 'string' ? body.host : typeof body.smbUrl === 'string' ? body.smbUrl : '';
		const res = await openNativeSmbConnectDialog(target);
		return json(res, { status: res.ok ? 200 : 400, headers: NO_STORE });
	}

	return localApiError('invalid_action', 400, `Unknown storage action: ${action}`);
};
