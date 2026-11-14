// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { env } from '$env/dynamic/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listRebrandJobs, startRebrandJob } from '$lib/server/branding-service';
import { BrandingReviewError } from '$lib/server/branding-reviews';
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
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const job = startRebrandJob(runtime, sourceShas);
		return json({ ok: true, job }, { status: 202 });
	} catch (error) {
		if (error instanceof BrandingReviewError) {
			return json({ ok: false, error: error.code, message: error.message }, { status: error.status });
		}
		const message = error instanceof Error ? error.message : String(error);
		const status = message.startsWith('no_approved_branding') ? 422 : 500;
		return json({ ok: false, error: 'branding_rebrand_failed', message }, { status });
	}
};
