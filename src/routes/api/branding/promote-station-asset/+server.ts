// SPDX-License-Identifier: MIT
import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import {
	projectBrandingReviewRecord,
	promoteToUnbrandedStationAsset
} from '$lib/server/branding-service';
import { BrandingReviewError } from '$lib/server/branding-reviews';
import { getShowrunnerAutopilot } from '$lib/server/showrunner-autopilot';
import { requireLocalControlPlane } from '../../local/_control-plane';

const promoteSchema = z.object({
	sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
	sourcePath: z.string().min(1).max(4096),
	title: z.string().trim().min(1).max(200),
	artist: z.string().trim().max(200).optional(),
	reviewerName: z.string().trim().max(120).optional(),
	expectedUpdatedAt: z.string().nullable().optional()
});

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	const parsed = promoteSchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'promote_station_asset_invalid',
				message: 'Promoting a station asset requires sourceSha256, sourcePath, and title.'
			},
			{ status: 400 }
		);
	}
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const result = await promoteToUnbrandedStationAsset(runtime, parsed.data);
		getShowrunnerAutopilot().markKnowledgeGraphDirty();
		return json({
			ok: true,
			stationAsset: result.stationAsset,
			saved: projectBrandingReviewRecord(result.saved)
		});
	} catch (error) {
		if (error instanceof BrandingReviewError) {
			return json(
				{ ok: false, error: error.code, message: error.message },
				{ status: error.status }
			);
		}
		return json(
			{
				ok: false,
				error: 'promote_station_asset_failed',
				message:
					error instanceof Error
						? error.message
						: 'Could not move video to unbranded station assets.'
			},
			{ status: 500 }
		);
	}
};
