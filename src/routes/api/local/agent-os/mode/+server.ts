// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { listStudioMcpTools } from '$lib/server/agent-os/action-registry';
import { getAgentOsHub, getOrCreateAgentOsToken } from '$lib/server/agent-os/session-hub';
import { requireLocalControlPlane } from '../../_control-plane';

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
							Authorization: `Bearer ${token}`
						}
					}
				}
			},
			recentReceipts: snap.recentReceipts.slice(0, 12)
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const raw = await event.request.json().catch(() => null);
	const parsed = modeSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{ ok: false, error: 'agent_os_mode_invalid', message: 'Invalid Agent OS mode request.' },
			{ status: 400 }
		);
	}
	const hub = getAgentOsHub();
	if (parsed.data.drivingMode) {
		hub.setDrivingMode(parsed.data.drivingMode, 'operator');
	}
	if (parsed.data.action === 'take_wheel') {
		hub.takeWheel(parsed.data.reason || 'Operator took the wheel');
	} else if (parsed.data.action === 'resume_agent') {
		hub.resumeAgent();
	}
	if (typeof parsed.data.signalsEnabled === 'boolean') {
		hub.setSignalsEnabled(parsed.data.signalsEnabled);
	}
	return json(
		{
			ok: true,
			drivingState: hub.getDrivingState()
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
};
