// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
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

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const body = await event.request.json().catch(() => ({}));
		const sourceShas = Array.isArray(body?.sourceShas)
			? body.sourceShas.filter((value: unknown): value is string => typeof value === 'string')
			: undefined;
		const includeNeedsCorrection = body?.includeNeedsCorrection === true;
		const includePending = body?.includePending === true;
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
