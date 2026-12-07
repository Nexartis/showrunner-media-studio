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
		if (body?.confirm !== true) {
			return json(
				{
					ok: false,
					error: 'research_confirmation_required',
					message: 'Creating a SIGNAL research topic requires confirm:true.'
				},
				{ status: 400 }
			);
		}
		if (!body || typeof body.subject !== 'string' || !body.subject.trim()) {
			return json(
				{
					ok: false,
					error: 'research_subject_required',
					message: 'A creator subject is required.'
				},
				{ status: 422 }
			);
		}
		if (body.subject.trim().length > 200) {
			return json(
				{
					ok: false,
					error: 'research_subject_too_long',
					message: 'A creator subject must be 200 characters or fewer.'
				},
				{ status: 422 }
			);
		}
		if (typeof body.featuredWork === 'string' && body.featuredWork.length > 200) {
			return json(
				{
					ok: false,
					error: 'research_featured_work_too_long',
					message: 'The featured work must be 200 characters or fewer.'
				},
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
		// The upstream reader can embed request URLs; the class is the operator
		// contract and the detail stays in the server log.
		console.error('[branding/research] research_topic_failed', { message });
		return json(
			{
				ok: false,
				error: 'research_topic_failed',
				message: 'The SIGNAL research topic could not be created.'
			},
			{ status: 502 }
		);
	}
};
