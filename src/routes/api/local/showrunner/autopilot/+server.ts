// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getShowrunnerAutopilot } from '$lib/server/showrunner-autopilot';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function parseOptionalNumber(value: unknown): number | undefined {
	if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (!trimmed) return undefined;
		const parsed = Number(trimmed);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	return undefined;
}

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const autopilot = getShowrunnerAutopilot();
	return json(
		{ ok: true, diskUsage: autopilot.getDiskUsage(), ...autopilot.getSnapshot() },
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

	const autopilot = getShowrunnerAutopilot();
	const action = typeof body.action === 'string' ? body.action.trim() : 'poll_now';

	if (action === 'poll_now') {
		const snapshot = await autopilot.pollNow('manual');
		return json(
			{ ok: true, diskUsage: autopilot.getDiskUsage(), ...snapshot },
			{ headers: NO_STORE }
		);
	}

	if (action === 'pause') {
		return json(
			{ ok: true, diskUsage: autopilot.getDiskUsage(), ...autopilot.updateConfig({ enabled: false }) },
			{ headers: NO_STORE }
		);
	}

	if (action === 'resume') {
		const snapshot = autopilot.updateConfig({ enabled: true });
		return json(
			{ ok: true, diskUsage: autopilot.getDiskUsage(), ...snapshot },
			{ headers: NO_STORE }
		);
	}

	if (action === 'sweep_disk') {
		const dryRun = body.dryRun === true;
		const sweep = autopilot.runDiskSweep(dryRun);
		return json(
			{ ok: true, sweep, diskUsage: autopilot.getDiskUsage(), ...autopilot.getSnapshot() },
			{ headers: NO_STORE }
		);
	}

	if (action === 'update') {
		const patch =
			body.config && typeof body.config === 'object'
				? (body.config as Record<string, unknown>)
				: body;
		const intervalMinutes = parseOptionalNumber(patch.intervalMinutes);
		const lookbackDays = parseOptionalNumber(patch.lookbackDays);
		const localBrandedCacheLimitGb = parseOptionalNumber(patch.localBrandedCacheLimitGb);
		const defaultPreset =
			patch.defaultPreset === 'music-video' || patch.defaultPreset === 'collection-standard'
				? patch.defaultPreset
				: undefined;
		autopilot.updateConfig({
			...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
			...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
			...(lookbackDays !== undefined ? { lookbackDays } : {}),
			...(typeof patch.autoDownload === 'boolean' ? { autoDownload: patch.autoDownload } : {}),
			...(typeof patch.autoAnalyzeQc === 'boolean'
				? { autoAnalyzeQc: patch.autoAnalyzeQc }
				: {}),
			...(typeof patch.autoDeepCatalog === 'boolean'
				? { autoDeepCatalog: patch.autoDeepCatalog }
				: {}),
			...(typeof patch.autoKnowledgeGraphSync === 'boolean'
				? { autoKnowledgeGraphSync: patch.autoKnowledgeGraphSync }
				: {}),
			...(typeof patch.autoResearch === 'boolean' ? { autoResearch: patch.autoResearch } : {}),
			...(typeof patch.autoBrand === 'boolean' ? { autoBrand: patch.autoBrand } : {}),
			...(typeof patch.autoUploadBranded === 'boolean'
				? { autoUploadBranded: patch.autoUploadBranded }
				: {}),
			...(typeof patch.autoDeletePublishedWheels === 'boolean'
				? { autoDeletePublishedWheels: patch.autoDeletePublishedWheels }
				: {}),
			...(localBrandedCacheLimitGb !== undefined ? { localBrandedCacheLimitGb } : {}),
			...(defaultPreset !== undefined ? { defaultPreset } : {})
		});
		if (localBrandedCacheLimitGb !== undefined || patch.autoDeletePublishedWheels === true) {
			autopilot.runDiskSweep(false);
		}
		return json(
			{ ok: true, diskUsage: autopilot.getDiskUsage(), ...autopilot.getSnapshot() },
			{ headers: NO_STORE }
		);
	}

	return localApiError('autopilot_action_invalid', 400, `Unsupported autopilot action: ${action}`);
};
