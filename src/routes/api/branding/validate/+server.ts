// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { env } from '$env/dynamic/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { projectBrandingReviewList, validateBrandingReviews } from '$lib/server/branding-service';
import { requireLocalControlPlane } from '../../local/_control-plane';

const validateSchema = z.object({
	sourceShas: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional()
});

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	const parsed = validateSchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'branding_validate_invalid',
				message: 'sourceShas must be a list of 64-character source digests.'
			},
			{ status: 400 }
		);
	}
	try {
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const result = await validateBrandingReviews(runtime, parsed.data.sourceShas);
		return json({ ok: true, ...projectBrandingReviewList(result) });
	} catch {
		return json(
			{
				ok: false,
				error: 'branding_validation_failed',
				message: 'SIGNAL validation could not be completed.'
			},
			{ status: 502 }
		);
	}
};
