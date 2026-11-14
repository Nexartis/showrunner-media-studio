// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	compilationDraftSchema,
	finalReviewSchema,
	type CompilationDraft
} from '../../src/lib/compilation/draft';
import {
	buildFinalPlan,
	buildPlaylistHandoff,
	createBlankFinalReview,
	evaluateFinalReview,
	resolveAllHolds
} from '../../src/lib/compilation/final-review';

const sha = 'a'.repeat(64);

function draft(): CompilationDraft {
	return compilationDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Weekly held draft',
		clips: [
			{
				id: 'clip-one',
				contentDid: 'did:content:one',
				title: 'Gold Hour',
				artist: 'Blake Brody',
				creatorDid: 'did:creator:one',
				handle: 'X: @blakebrody',
				handleColor: '#ffffff',
				color: '#1e293b',
				durationSeconds: 60,
				sourceDurationSeconds: 120,
				filePath: '/media/one.mp4',
				sourceSha256: sha,
				originalFilePath: '/media/one-original.mp4',
				originalSha256: sha,
				sourceKind: 'existing-approved',
				overlayPolicy: 'preserve-source',
				reviewStatus: 'hold',
				holdReasons: ['Creator identity requires review'],
				metadataEvidence: {},
				isPremiere: true,
				transitionToNext: { type: 'dissolve', durationSeconds: 0.75 }
			},
			{
				id: 'clip-two',
				contentDid: 'did:content:two',
				title: 'In The Hours Between',
				artist: 'Veil Of Aurora',
				creatorDid: 'did:creator:two',
				handle: '',
				handleColor: '#ffffff',
				color: '#0f172a',
				durationSeconds: 60,
				sourceDurationSeconds: 90,
				filePath: '/media/two.mp4',
				sourceSha256: sha,
				originalFilePath: '/media/two-original.mp4',
				originalSha256: sha,
				sourceKind: 'existing-approved',
				overlayPolicy: 'preserve-source',
				reviewStatus: 'hold',
				holdReasons: ['Exact-format clearance requires review'],
				metadataEvidence: {}
			}
		],
		audioTracks: [],
		encoder: 'mac-hardware-h264',
		loudnessNormalize: true,
		brandingPolicy: 'preserve-source',
		note: 'held',
		finalReview: undefined
	});
}

function approvedReview() {
	const base = createBlankFinalReview(draft());
	return finalReviewSchema.parse({
		...base,
		operator: {
			role: 'operator',
			reviewerName: 'Tony',
			decision: 'approved',
			note: 'Operator approved the running order.',
			decidedAt: '2026-11-12T20:00:00.000Z'
		},
		curator: {
			role: 'curator',
			reviewerName: 'Curator',
			decision: 'approved',
			note: 'Curator approved.',
			decidedAt: '2026-11-12T20:01:00.000Z'
		},
		holdResolutions: [
			{
				clipId: 'clip-one',
				reason: 'Creator identity requires review',
				resolvedBy: 'operator',
				note: 'Identity evidence checked.',
				resolvedAt: '2026-11-12T20:00:00.000Z'
			},
			{
				clipId: 'clip-two',
				reason: 'Exact-format clearance requires review',
				resolvedBy: 'curator',
				note: 'Format checked.',
				resolvedAt: '2026-11-12T20:01:00.000Z'
			}
		]
	});
}

describe('final review readiness', () => {
	it('blocks an unapproved held draft', () => {
		const review = createBlankFinalReview(draft());
		const readiness = evaluateFinalReview(draft(), review);
		expect(readiness.ready).toBe(false);
		expect(readiness.unresolvedHoldCount).toBe(2);
		expect(readiness.blockers.map((row) => row.code)).toEqual(
			expect.arrayContaining([
				'operator_approval_missing',
				'curator_approval_missing',
				'hold_unresolved'
			])
		);
	});

	it('becomes ready only after both approvals and every hold resolution', () => {
		const readiness = evaluateFinalReview(draft(), approvedReview());
		expect(readiness).toMatchObject({
			ready: true,
			holdCount: 2,
			unresolvedHoldCount: 0,
			operatorApproved: true,
			curatorApproved: true
		});
		expect(readiness.blockers).toEqual([]);
	});

	it('treats needs-work as a blocker even when every hold is resolved', () => {
		const review = approvedReview();
		review.curator.decision = 'needs_work';
		const readiness = evaluateFinalReview(draft(), review);
		expect(readiness.ready).toBe(false);
		expect(readiness.blockers.map((row) => row.code)).toContain('curator_needs_work');
	});

	it('resolveAllHolds is idempotent and records the resolving role', () => {
		const first = resolveAllHolds(draft(), createBlankFinalReview(draft()), 'curator');
		const second = resolveAllHolds(draft(), first, 'curator');
		expect(second.holdResolutions).toHaveLength(2);
		expect(second.holdResolutions.every((row) => row.resolvedBy === 'curator')).toBe(true);
	});

	it('blocks a transition that cannot fit both clips', () => {
		const broken = draft();
		broken.clips[0].transitionToNext = { type: 'dissolve', durationSeconds: 60 };
		const review = approvedReview();
		const readiness = evaluateFinalReview(broken, review);
		expect(readiness.ready).toBe(false);
		expect(readiness.blockers.map((row) => row.code)).toContain('transition_invalid');
	});

	it('requires a playlist title and a valid mastering target', () => {
		const review = approvedReview();
		review.playlist.title = ' ';
		review.audioMastering.targetLufs = -8;
		const readiness = evaluateFinalReview(draft(), review);
		expect(readiness.blockers.map((row) => row.code)).toEqual(
			expect.arrayContaining(['playlist_title_required', 'audio_target_invalid'])
		);
	});
});

describe('final plan and playlist handoff', () => {
	it('builds a deterministic plan with labels and mastering options', () => {
		const review = approvedReview();
		review.overlays = { mode: 'add-labels', position: 'bottom-left', showPremiere: true };
		review.audioMastering.targetLufs = -16;
		review.audioMastering.encoder = 'software-h264';
		const plan = buildFinalPlan(draft(), review, 'media-compilation-test', 'aimvs-weekly');
		expect(plan).toMatchObject({
			compilationId: 'media-compilation-test',
			projectId: 'aimvs-weekly',
			encoder: 'software-h264',
			targetLufs: -16,
			loudnessNormalize: true
		});
		expect(plan.segments[0].label).toMatchObject({
			headline: 'Gold Hour',
			position: 'bottom-left',
			isPremiere: true
		});
		expect(plan.segments[1].label).toMatchObject({
			headline: 'In The Hours Between',
			isPremiere: false
		});
		expect(plan.totalDurationSeconds).toBe(119.25);
	});

	it('produces the exact OCME playlist handoff with ordered items and a stable idempotency key', () => {
		const artifact = {
			outputPath: '/artifacts/compilations/final/output.mp4',
			sha256: 'b'.repeat(64),
			byteLength: 123456,
			totalDurationSeconds: 119.25
		};
		const handoff = buildPlaylistHandoff(draft(), artifact, approvedReview(), 'aimvs-weekly');
		expect(handoff.schema).toBe('aimvs-showrunner-playlist-handoff/v1');
		expect(handoff.compilation.projectId).toBe('aimvs-weekly');
		expect(handoff.saveCompilation).toMatchObject({
			title: 'Weekly held draft',
			status: 'approved',
			publishToBroadcaster: false,
			idempotencyKey: `aimvs-wheel-${'b'.repeat(24)}`
		});
		expect(handoff.saveCompilation.items).toEqual([
			{
				title: 'Gold Hour',
				creatorName: 'Blake Brody',
				order: 1,
				xHandle: '@blakebrody'
			},
			{ title: 'In The Hours Between', creatorName: 'Veil Of Aurora', order: 2 }
		]);
		expect(handoff.wheelUpload).toMatchObject({
			kind: 'show_reel',
			filePath: '/artifacts/compilations/final/output.mp4',
			playlistId: '<from saveCompilation response>',
			playlistDid: '<from saveCompilation response>'
		});
		expect(buildPlaylistHandoff(draft(), artifact, approvedReview(), 'aimvs-weekly')).toEqual(handoff);
	});
});
