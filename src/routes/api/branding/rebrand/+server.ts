// SPDX-License-Identifier: MIT
import * as env from '$app/env/private';
import { z } from 'zod';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listRebrandJobs, startRebrandJob } from '$lib/server/branding-service';
import { BrandingReviewError } from '$lib/server/branding-reviews';
import { logger } from '$lib/server/logger';
import { requireLocalControlPlane } from '../../local/_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	return json({ ok: true, jobs: listRebrandJobs() });
};

const requestSchema = z
	.object({
		sourceShas: z
			.array(z.string().regex(/^[a-f0-9]{64}$/u))
			.min(1)
			.optional(),
		includeNeedsCorrection: z.boolean().optional(),
		includePending: z.boolean().optional()
	})
	.strict()
	.refine((v) => !(v.includePending || v.includeNeedsCorrection) || v.sourceShas !== undefined);

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const parsed = requestSchema.safeParse(await event.request.json().catch(() => null));
		if (!parsed.success)
			return json(
				{
					ok: false,
					error: 'branding_selection_invalid',
					message: 'Select the videos to render and try again.'
				},
				{ status: 400 }
			);
		const { sourceShas, includeNeedsCorrection = false, includePending = false } = parsed.data;
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		// The service derives an idempotency key from the approved-label set, so a
		// retried POST replays the running/completed job instead of duplicating it.
		const job = startRebrandJob(runtime, sourceShas, { includeNeedsCorrection, includePending });
		return json({ ok: true, job }, { status: 202 });
	} catch (error) {
		if (error instanceof BrandingReviewError) {
			return json(
				{ ok: false, error: error.code, error_class: error.code, message: error.message },
				{ status: error.status }
			);
		}
		logger.error('branding_rebrand_failed', {
			reason: error instanceof Error ? error.message : String(error)
		});
		return json(
			{
				ok: false,
				error: 'branding_rebrand_failed',
				error_class: 'branding_rebrand_failed',
				message: 'The re-brand job could not be started.'
			},
			{ status: 500 }
		);
	}
};
