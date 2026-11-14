// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { env } from '$env/dynamic/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { validateBrandingReviews } from '$lib/server/branding-service';
import { requireLocalControlPlane } from '../../local/_control-plane';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const body = await event.request.json().catch(() => ({}));
		const sourceShas = Array.isArray(body?.sourceShas)
			? body.sourceShas.filter((value: unknown): value is string => typeof value === 'string')
			: undefined;
		const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
		const result = await validateBrandingReviews(runtime, sourceShas);
		return json({ ok: true, ...result });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return json({ ok: false, error: 'branding_validation_failed', message }, { status: 502 });
	}
};
