import { describe, expect, it } from 'vitest';

import { createFixtureDraft } from '$lib/local';
import {
	buildGenerationSubmission,
	draftRevisionSnapshotSha256
} from '$lib/components/studio/generation-mode';

describe('Studio generation mode requests', () => {
	it('keeps the local workflow on its zero-cost fixture contract', async () => {
		const draft = { ...createFixtureDraft(), revision: 3 };

		await expect(
			buildGenerationSubmission({
				mode: 'fixture',
				draft,
				referencesRightsComplete: true,
				approvedMaxUsd: 9,
				simulateUnknown: true
			})
		).resolves.toMatchObject({
			mode: 'fixture',
			projectId: draft.id,
			briefRevision: 3,
			output: { resolution: '1080p', aspectRatio: '16:9', durationSeconds: 8 },
			spendApproval: { approved: true, amountUsd: 0, currency: 'USD' },
			simulate: 'submission_unknown'
		});
	});

	it('builds the live admission shape with a digest of the exact draft revision', async () => {
		const draft = { ...createFixtureDraft(), revision: 7 };
		const submission = await buildGenerationSubmission({
			mode: 'live',
			draft,
			referencesRightsComplete: true,
			approvedMaxUsd: 1.25,
			simulateUnknown: true
		});

		expect(submission).toEqual({
			mode: 'live',
			projectId: draft.id,
			briefRevision: 7,
			revisionSnapshotSha256: await draftRevisionSnapshotSha256(draft),
			spec: {
				kind: 'text-to-video',
				prompt: draft.prompt,
				output: {
					raster: 'full-hd-1080',
					aspectRatio: '16:9',
					duration: 8,
					container: 'mp4',
					generateAudio: true,
					watermark: false,
					returnLastFrame: false
				}
			},
			referencesRightsComplete: true,
			spendApproval: { approved: true, amountUsd: 1.25, currency: 'USD' }
		});
		expect(submission).not.toHaveProperty('simulate');
	});

	it('never fabricates live reference-rights clearance', async () => {
		const submission = await buildGenerationSubmission({
			mode: 'live',
			draft: { ...createFixtureDraft(), revision: 2 },
			referencesRightsComplete: false,
			approvedMaxUsd: 1
		});

		expect(submission.referencesRightsComplete).toBe(false);
	});
});
