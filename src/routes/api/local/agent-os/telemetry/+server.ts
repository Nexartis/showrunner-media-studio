// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import { requireLocalControlPlane } from '../../_control-plane';

const pointerSchema = z
	.object({
		xPct: z.number().min(0).max(100),
		yPct: z.number().min(0).max(100),
		viewportWidth: z.number().int().min(100).max(16384).optional(),
		viewportHeight: z.number().int().min(100).max(16384).optional(),
		hoveredTarget: z.string().max(160).nullable().optional(),
		hoveredItemId: z.string().max(200).nullable().optional(),
		hoveredLabel: z.string().max(160).nullable().optional(),
		dwellMs: z.number().int().min(0).max(3_600_000).optional()
	})
	.nullable();

const playerSchema = z
	.object({
		variant: z.enum(['branded', 'original']).optional(),
		currentTime: z.number().min(0).max(86_400).optional(),
		duration: z.number().min(0).max(86_400).optional(),
		isPlaying: z.boolean().optional(),
		muted: z.boolean().optional()
	})
	.nullable();

const gestureSchema = z.object({
	kind: z.enum([
		'click',
		'hotkey',
		'edit',
		'seek',
		'navigate',
		'select',
		'dwell',
		'chat',
		'take_wheel',
		'resume_agent',
		'mode_change',
		'prompt_response'
	]),
	station: z.string().max(64).default('branding'),
	target: z.string().max(160).nullable().optional(),
	itemId: z.string().max(200).nullable().optional(),
	label: z.string().max(200).nullable().optional(),
	detail: z.record(z.string(), z.unknown()).optional()
});

const telemetrySchema = z.object({
	station: z.string().max(64).optional(),
	subTab: z.string().max(64).nullable().optional(),
	selectedItemId: z.string().max(200).nullable().optional(),
	selectedTitle: z.string().max(240).nullable().optional(),
	selectedArtist: z.string().max(200).nullable().optional(),
	selectedHandle: z.string().max(160).nullable().optional(),
	filter: z.string().max(64).nullable().optional(),
	search: z.string().max(200).nullable().optional(),
	dirty: z.boolean().optional(),
	openDrawers: z.array(z.string().max(64)).max(12).optional(),
	focusedTarget: z.string().max(160).nullable().optional(),
	scrollYPct: z.number().min(0).max(100).optional(),
	pointer: pointerSchema.optional(),
	player: playerSchema.optional(),
	gestures: z.array(gestureSchema).max(20).optional()
});

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	return json({ ok: true, snapshot: getAgentOsHub().getSnapshot() });
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const raw = await event.request.json().catch(() => null);
	const parsed = telemetrySchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{ ok: false, error: 'telemetry_invalid', message: 'Invalid telemetry payload.' },
			{ status: 400 }
		);
	}
	const hub = getAgentOsHub();
	const telemetry = hub.ingestTelemetry(parsed.data);
	return json({
		ok: true,
		telemetry,
		drivingState: hub.getDrivingState()
	});
};
