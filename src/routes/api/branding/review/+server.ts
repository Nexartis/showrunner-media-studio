// SPDX-License-Identifier: MIT
import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import {
	listBrandingReviews,
	projectBrandingReviewList,
	projectBrandingReviewRecord,
	saveBrandingReview
} from '$lib/server/branding-service';
import { TRANSIENT_STORAGE_ERROR_CODES } from '$lib/server/working-storage';
import {
	BRANDING_CONTENT_TAGS,
	BRANDING_CONTEXT_FLAGS,
	BRANDING_DECISIONS,
	BrandingReviewError
} from '$lib/server/branding-reviews';
import { getShowrunnerAutopilot } from '$lib/server/showrunner-autopilot';
import { requireLocalControlPlane } from '../../local/_control-plane';

const reviewSchema = z.object({
	sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
	sourcePath: z.string().min(1).max(4096),
	title: z.string().trim().min(1).max(200),
	artist: z.string().trim().min(1).max(200),
	handle: z.string().max(240).optional(),
	platform: z.string().max(80).optional(),
	template: z.string().max(120).optional(),
	decision: z.enum(BRANDING_DECISIONS).optional(),
	note: z.string().max(2000).optional(),
	reviewerName: z.string().max(120).optional(),
	isPremiere: z.boolean().optional(),
	contentTags: z.array(z.enum(BRANDING_CONTENT_TAGS)).optional(),
	dismissedFlags: z.array(z.enum(BRANDING_CONTEXT_FLAGS)).optional(),
	reviewedRender: z.string().regex(/^[a-f0-9]{64}$/).nullable().default(null),
	expectedUpdatedAt: z.string().nullable().optional()
});

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		return json({ ok: true, ...projectBrandingReviewList(listBrandingReviews(runtime)) });
	} catch (err) {
		const code = (err as NodeJS.ErrnoException | null)?.code ?? null;
		const isTransientStorage = Boolean(code && TRANSIENT_STORAGE_ERROR_CODES.has(code));
		return json(
			{
				ok: false,
				error: isTransientStorage ? 'working_storage_offline' : 'branding_review_list_failed',
				...(isTransientStorage ? { storageState: 'warming_up', recoverable: true, retryAfterMs: 2500 } : {}),
				message: isTransientStorage
					? 'Working storage is waking up — retrying automatically…'
					: 'The branding review list could not be loaded.'
			},
			{ status: isTransientStorage ? 503 : 500 }
		);
	}
};

export const PUT: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	const parsed = reviewSchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'branding_review_invalid',
				message: 'A label review needs a source digest, path, title and artist.'
			},
			{ status: 400 }
		);
	}
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const saved = saveBrandingReview(runtime, parsed.data);
		if (saved.decision === 'approved') {
			getShowrunnerAutopilot().scheduleBrandedUploadSync();
		}
		return json({ ok: true, saved: projectBrandingReviewRecord(saved) });
	} catch (error) {
		if (error instanceof BrandingReviewError) {
			return json({ ok: false, error: error.code, message: error.message }, { status: error.status });
		}
		return json(
			{
				ok: false,
				error: 'branding_review_save_failed',
				message: 'The label review could not be saved.'
			},
			{ status: 422 }
		);
	}
};
