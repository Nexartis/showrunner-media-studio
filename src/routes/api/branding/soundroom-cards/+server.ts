// SPDX-License-Identifier: MIT
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { requireLocalControlPlane } from '../../local/_control-plane';
import {
	ensureSoundRoomCardsForReviewAsync,
	inspectSoundRoomCardsForReview
} from '$lib/server/soundroom-cards';
import { logger } from '$lib/server/logger';

const postSchema = z
	.object({
		sourceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
		sourcePath: z.string().max(1024).optional(),
		title: z.string().max(240).optional(),
		artist: z.string().max(240).optional(),
		handle: z.string().max(240).optional(),
		subtitle: z.string().max(160).optional(),
		attach: z.boolean().optional().default(false),
		force: z.boolean().optional().default(false)
	})
	.strict();

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	const sha = event.url.searchParams.get('sourceSha256')?.trim() ?? '';
	if (!/^[a-f0-9]{64}$/u.test(sha)) {
		return json({ ok: false, error: 'invalid_source_sha256' }, { status: 400 });
	}
	const info = inspectSoundRoomCardsForReview(sha);
	if (!info) {
		return json({ ok: false, error: 'soundroom_review_not_found' }, { status: 404 });
	}
	return json({ ok: true, ...info });
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	const parsed = postSchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) {
		return json(
			{ ok: false, error: 'soundroom_cards_request_invalid', issues: parsed.error.issues },
			{ status: 400 }
		);
	}
	try {
		const result = await ensureSoundRoomCardsForReviewAsync({
			sourceSha256: parsed.data.sourceSha256,
			sourcePath: parsed.data.sourcePath,
			title: parsed.data.title,
			artist: parsed.data.artist,
			handle: parsed.data.handle,
			subtitle: parsed.data.subtitle,
			attach: parsed.data.attach,
			force: parsed.data.force
		});
		return json(result);
	} catch (error) {
		logger.error('soundroom_cards_generate_failed', {
			sourceSha256: parsed.data.sourceSha256,
			reason: error instanceof Error ? error.message : String(error)
		});
		return json(
			{
				ok: false,
				error: 'soundroom_cards_generate_failed',
				message: error instanceof Error ? error.message : 'Failed to generate SoundRoom cards.'
			},
			{ status: 500 }
		);
	}
};
