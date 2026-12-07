// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { listStudioMcpTools } from '$lib/server/agent-os/action-registry';
import { getAgentOsHub, getOrCreateAgentOsToken } from '$lib/server/agent-os/session-hub';
import { RequestBodyError, readBoundedJson } from '$lib/server/local-request-guard';
import { localApiError, requireLocalControlPlane } from '../../_control-plane';

const MAX_MODE_BYTES = 64 * 1024;
const NO_STORE = { 'cache-control': 'no-store' } as const;

const modeSchema = z.object({
	drivingMode: z.enum(['observe', 'codrive', 'autopilot']).optional(),
	action: z.enum(['take_wheel', 'resume_agent']).optional(),
	reason: z.string().max(160).optional(),
	signalsEnabled: z.boolean().optional()
});

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const hub = getAgentOsHub();
	const snap = hub.getSnapshot();
	const token = getOrCreateAgentOsToken();
	const mcpUrl = `${event.url.origin}/api/mcp`;
	// Preserve local Settings 1-click copy compatibility by default while honoring
	// explicit `?includeToken=0` redaction or `?includeToken=1`.
	const includeTokenParam = event.url.searchParams.get('includeToken');
	const includeToken = includeTokenParam !== '0' && includeTokenParam !== 'false';
	const authHeaderValue = includeToken ? `Bearer ${token}` : 'Bearer <MEDIA_STUDIO_AGENT_OS_TOKEN>';

	return json(
		{
			ok: true,
			drivingState: hub.getDrivingState(),
			agents: snap.agents,
			toolCount: listStudioMcpTools().length,
			mcpUrl,
			tokenPreview: `${token.slice(0, 8)}…${token.slice(-4)}`,
			mcpClientConfig: {
				mcpServers: {
					'showrunner-media-studio': {
						type: 'http',
						url: mcpUrl,
						headers: {
							Authorization: authHeaderValue
						}
					}
				}
			},
			recentReceipts: snap.recentReceipts.slice(0, 12)
		},
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	let raw: unknown;
	try {
		raw = await readBoundedJson(event.request, MAX_MODE_BYTES);
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return localApiError(err.errorClass, err.status, err.message);
		}
		raw = null;
	}

	const parsed = modeSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{ ok: false, error: 'agent_os_mode_invalid', message: 'Invalid Agent OS mode request.' },
			{ status: 400, headers: NO_STORE }
		);
	}
	const hub = getAgentOsHub();
	let abortedTurnIds: string[] | undefined;
	if (parsed.data.drivingMode) {
		hub.setDrivingMode(parsed.data.drivingMode, 'operator');
	}
	if (parsed.data.action === 'take_wheel') {
		const taken = hub.takeWheel(parsed.data.reason || 'Operator took the wheel');
		abortedTurnIds = taken.abortedTurnIds;
	} else if (parsed.data.action === 'resume_agent') {
		hub.resumeAgent();
	}
	if (typeof parsed.data.signalsEnabled === 'boolean') {
		hub.setSignalsEnabled(parsed.data.signalsEnabled);
	}
	return json(
		{
			ok: true,
			drivingState: hub.getDrivingState(),
			...(abortedTurnIds !== undefined ? { abortedTurnIds } : {})
		},
		{ headers: NO_STORE }
	);
};
