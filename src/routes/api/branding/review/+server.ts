// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { env } from '$env/dynamic/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listBrandingReviews, saveBrandingReview } from '$lib/server/branding-service';
import { BrandingReviewError } from '$lib/server/branding-reviews';
import { requireLocalControlPlane } from '../../local/_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		return json({ ok: true, ...listBrandingReviews(runtime) });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return json({ ok: false, error: 'branding_review_list_failed', message }, { status: 500 });
	}
};

export const PUT: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const body = await event.request.json();
		if (!body || typeof body !== 'object') {
			return json({ ok: false, error: 'branding_review_invalid' }, { status: 400 });
		}
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const saved = saveBrandingReview(runtime, body);
		return json({ ok: true, saved });
	} catch (error) {
		if (error instanceof BrandingReviewError) {
			return json({ ok: false, error: error.code, message: error.message }, { status: error.status });
		}
		const message = error instanceof Error ? error.message : String(error);
		return json({ ok: false, error: 'branding_review_save_failed', message }, { status: 422 });
	}
};
