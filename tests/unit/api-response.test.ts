// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import { apiError, refusalBody } from '../../src/lib/server/api-response';

describe('canonical refusal envelope (NEE-P-CONSISTENT)', () => {
	it('puts the class on error, keeps message, and carries the compatibility alias', () => {
		expect(refusalBody('draft_changed', 'Reload the draft.')).toEqual({
			ok: false,
			error: 'draft_changed',
			error_class: 'draft_changed',
			message: 'Reload the draft.'
		});
	});

	it('emits the same wire shape from apiError with the request id', async () => {
		const response = apiError('final_review_blocked', 'Resolve every blocker.', 'req-1', 422);
		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			ok: false,
			error: 'final_review_blocked',
			error_class: 'final_review_blocked',
			message: 'Resolve every blocker.',
			requestId: 'req-1'
		});
	});
});
