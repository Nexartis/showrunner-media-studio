// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { createFixtureDraft } from '$lib/local';
import {
	buildGenerationSubmission,
	draftRevisionSnapshotSha256,
	generationApprovalFingerprint
} from '$lib/components/studio/generation-mode';
import {
	composeStudioPrompt,
	parseApproximatePromptStages
} from '$lib/components/studio/prompt-composer';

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

	it('refuses generation when the finishing profile is invalid', async () => {
		const draft = createFixtureDraft();
		if (!draft.finishing) throw new Error('expected fixture finishing profile');
		draft.finishing.video.contrast = 9;
		await expect(
			buildGenerationSubmission({
				mode: 'fixture',
				draft,
				referencesRightsComplete: true,
				approvedMaxUsd: 0
			})
		).rejects.toThrow(/finishing_profile_invalid/);
	});

	it('builds the live admission shape with a digest of the exact draft revision', async () => {
		const draft = { ...createFixtureDraft(), revision: 7 };
		const exactPrompt = composeStudioPrompt({
			durationSeconds: draft.durationSeconds,
			subjectAction: draft.prompt,
			settingStyle: draft.settingStyle ?? '',
			camera: draft.cameraDirection ?? '',
			audio: draft.audioDirection ?? '',
			stagePlan: parseApproximatePromptStages(draft.timingBeats),
			consistencyExclusions: draft.negativeConstraints,
			advancedOverride: {
				enabled: draft.advancedPromptEnabled ?? false,
				prompt: draft.advancedPromptOverride ?? ''
			}
		}).prompt;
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
				prompt: exactPrompt,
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
			referenceRights: [],
			referencesRightsComplete: true,
			spendApproval: { approved: true, amountUsd: 1.25, currency: 'USD' }
		});
		expect(submission).not.toHaveProperty('simulate');
		expect(exactPrompt).toContain('Approximate stage plan');
		expect(exactPrompt).toContain('Consistency and exclusions');
	});

	it('carries the full 30 second bumper boundary to fixture and live requests', async () => {
		const draft = {
			...createFixtureDraft(),
			durationSeconds: 30,
			timingBeats:
				'0–4s — hook; 4–12s — establish the signal; 12–22s — build; 22–27s — resolve; 27–30s — clean hold'
		};
		const fixture = await buildGenerationSubmission({
			mode: 'fixture',
			draft,
			referencesRightsComplete: true,
			approvedMaxUsd: 0
		});
		const live = await buildGenerationSubmission({
			mode: 'live',
			draft,
			referencesRightsComplete: true,
			approvedMaxUsd: 1
		});

		if (fixture.mode !== 'fixture' || live.mode !== 'live') {
			throw new Error('generation mode narrowed to the wrong submission contract');
		}
		expect(fixture.output.durationSeconds).toBe(30);
		expect(live.spec.output.duration).toBe(30);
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

	it('submits only stable image identity and rights evidence for live admission', async () => {
		const draft = createFixtureDraft();
		draft.references = [
			{
				id: 'ref-1234567890abcdef1234567890abcdef',
				assetId: 'ref-1234567890abcdef1234567890abcdef',
				kind: 'image',
				use: 'character',
				name: 'Mara in red coat',
				sourceLabel: 'Uploaded',
				mediaType: 'image/png',
				sha256: 'b'.repeat(64),
				byteLength: 2048,
				width: 640,
				height: 480,
				rights: {
					ownership: 'owned',
					territory: 'worldwide',
					trademarkCleared: true,
					likenessCleared: true,
					voiceCleared: true,
					providerDisclosureAllowed: true
				}
			}
		];
		const submission = await buildGenerationSubmission({
			mode: 'live',
			draft,
			referencesRightsComplete: true,
			approvedMaxUsd: 1.25
		});
		if (submission.mode !== 'live') throw new Error('expected live submission');
		expect(submission.spec).toMatchObject({
			kind: 'reference-to-video',
			intent: 'create',
			references: [
				{
					kind: 'image',
					assetId: 'ref-1234567890abcdef1234567890abcdef',
					projectId: draft.id,
					sha256: 'b'.repeat(64)
				}
			]
		});
		expect(JSON.stringify(submission.spec)).not.toContain('deliveryUrl');
		expect(submission.referenceRights).toEqual([
			expect.objectContaining({
				assetId: 'ref-1234567890abcdef1234567890abcdef',
				projectId: draft.id,
				sha256: 'b'.repeat(64),
				ownership: 'owned',
				territory: 'worldwide'
			})
		]);
		expect('prompt' in submission.spec ? submission.spec.prompt : '').toContain(
			'character — Mara in red coat'
		);
	});

	it('requires a fresh live approval when the spend maximum or mode changes', () => {
		const request = {
			mode: 'live' as const,
			prompt: 'Exact compiled request',
			durationSeconds: 30,
			resolution: '1080p' as const,
			aspectRatio: '16:9' as const,
			approvedMaxUsd: 1.25,
			creativeSnapshot: { references: [{ assetId: 'ref-a', sha256: 'a'.repeat(64) }] }
		};
		const approved = generationApprovalFingerprint(request);

		expect(generationApprovalFingerprint({ ...request, approvedMaxUsd: 2 })).not.toBe(approved);
		expect(generationApprovalFingerprint({ ...request, mode: 'fixture' })).not.toBe(approved);
		expect(generationApprovalFingerprint({ ...request, mode: 'fixture', approvedMaxUsd: 99 })).toBe(
			generationApprovalFingerprint({ ...request, mode: 'fixture', approvedMaxUsd: 0 })
		);
		expect(
			generationApprovalFingerprint({
				...request,
				creativeSnapshot: { references: [{ assetId: 'ref-b', sha256: 'b'.repeat(64) }] }
			})
		).not.toBe(approved);
		expect(
			generationApprovalFingerprint({
				...request,
				creativeSnapshot: {
					references: [{ assetId: 'ref-a', sha256: 'a'.repeat(64) }],
					finishing: { safeArea: 'tiktok' }
				}
			})
		).not.toBe(approved);
	});
});
