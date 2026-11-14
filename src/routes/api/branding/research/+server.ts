// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requestResearchTopic } from '$lib/server/branding-service';
import { ResearchValidationError } from '$lib/server/research-validation';
import { requireLocalControlPlane } from '../../local/_control-plane';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const body = await event.request.json();
		if (!body || typeof body.subject !== 'string' || !body.subject.trim()) {
			return json(
				{ ok: false, error: 'research_subject_required', message: 'A creator subject is required.' },
				{ status: 422 }
			);
		}
		const topic = await requestResearchTopic({
			subject: body.subject,
			featuredWork: typeof body.featuredWork === 'string' ? body.featuredWork : ''
		});
		return json({ ok: true, ...topic });
	} catch (error) {
		if (error instanceof ResearchValidationError) {
			return json(
				{ ok: false, error: error.code, message: error.message },
				{ status: error.status }
			);
		}
		const message = error instanceof Error ? error.message : String(error);
		return json({ ok: false, error: 'research_topic_failed', message }, { status: 502 });
	}
};
