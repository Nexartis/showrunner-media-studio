// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import * as env from '$app/env/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { isResponse, requireLocalControlPlane } from '../../local/_control-plane';
import { getShowrunnerBrandedUploadManager } from '$lib/server/showrunner-branded-upload';

const uploadRequestSchema = z
	.object({
		sourceShas: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).max(500).optional(),
		autoApprove: z.boolean().optional(),
		compId: z.string().max(120).nullable().optional(),
		trigger: z.enum(['manual', 'broadcast-delivery']).optional()
	})
	.strict();

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const manager = getShowrunnerBrandedUploadManager();
		const skipRemote = event.url.searchParams.get('live') === '0';
		if (skipRemote) {
			return json(
				{
					ok: true,
					activeJob: manager.getActiveJob(),
					lastJob: manager.getLastJob()
				},
				{ headers: { 'cache-control': 'no-store' } }
			);
		}
		const summary = await manager.inspectSyncSummary(runtime);
		return json({ ok: true, summary }, { headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		return json(
			{
				ok: false,
				error: 'branded_upload_status_failed',
				message: error instanceof Error ? error.message : 'Unable to check Showrunner branded library sync.'
			},
			{ status: 500 }
		);
	}
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const raw = await event.request.json().catch(() => ({}));
	const parsed = uploadRequestSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'branded_upload_request_invalid',
				message: 'Invalid branded upload request payload.'
			},
			{ status: 400 }
		);
	}
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const job = await getShowrunnerBrandedUploadManager().startUpload({
			runtime,
			sourceShas: parsed.data.sourceShas,
			autoApprove: parsed.data.autoApprove ?? true,
			compId: parsed.data.compId ?? null,
			trigger: parsed.data.trigger ?? 'manual'
		});
		return json({ ok: true, job }, { status: 202, headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const notConnected = message === 'showrunner_not_connected';
		return json(
			{
				ok: false,
				error: notConnected ? 'showrunner_not_connected' : 'branded_upload_start_failed',
				message: notConnected
					? 'Connect your Showrunner account first to upload approved branded videos.'
					: message
			},
			{ status: notConnected ? 422 : 500 }
		);
	}
};

export const DELETE: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const cancelled = getShowrunnerBrandedUploadManager().cancel();
	return json({ ok: true, cancelled }, { headers: { 'cache-control': 'no-store' } });
};
