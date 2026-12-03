// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { BrandingReviewError } from '$lib/server/branding-reviews';
import { analyzeBrandingReviews, projectBrandingReviewList } from '$lib/server/branding-service';
import { requireLocalControlPlane } from '../../local/_control-plane';

const analyzeSchema = z.object({
	sourceShas: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
	refresh: z.boolean().optional()
});

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	const parsed = analyzeSchema.safeParse(await event.request.json().catch(() => ({})));
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'branding_analyze_invalid',
				message: 'sourceShas must be a list of 64-character source digests.'
			},
			{ status: 400 }
		);
	}
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const result = await analyzeBrandingReviews(
			runtime,
			parsed.data.sourceShas,
			parsed.data.refresh === true
		);
		return json({
			ok: true,
			...projectBrandingReviewList(result.list),
			analyzedCount: result.analyzedCount,
			cachedCount: result.cachedCount,
			warnings: result.warnings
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
				error: 'branding_analysis_failed',
				message: error instanceof Error ? error.message : 'Video content analysis failed.'
			},
			{ status: 500 }
		);
	}
};
