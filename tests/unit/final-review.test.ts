// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';
import {
	compilationDraftSchema,
	finalReviewSchema,
	recordAudioSourceDigests,
	type CompilationDraft
} from '../../src/lib/compilation/draft';
import {
	audioSourceDigestVerdict,
	buildFinalPlan,
	buildPlaylistHandoff,
	createBlankFinalReview,
	evaluateFinalReview,
	resolveAllHolds,
	resolvePersistedFinalReview
} from '../../src/lib/compilation/final-review';
import { parseMediaCompilationRenderPlan } from '../../src/lib/media/compilation';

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
		review.audioMastering.truePeakDbtp = -2.5;
		review.audioMastering.encoder = 'software-h264';
		const plan = buildFinalPlan(draft(), review, 'media-compilation-test', 'aimvs-weekly');
		expect(plan).toMatchObject({
			compilationId: 'media-compilation-test',
			projectId: 'aimvs-weekly',
			encoder: 'software-h264',
			targetLufs: -16,
			truePeakDbtp: -2.5,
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
		expect(buildFinalPlan(draft(), approvedReview(), 'id', 'p').truePeakDbtp).toBe(-2);
	});

	it('maps audio tracks into the render plan, including muted and ducking intent', () => {
		const withAudio = draft();
		withAudio.audioTracks = [
			{
				id: 'vo',
				role: 'voiceover',
				filePath: '/media/vo.wav',
				volume: 1.2,
				duckMusic: true,
				sourceSha256: sha
			},
			{
				id: 'bed',
				role: 'music',
				filePath: '/media/bed.wav',
				volume: 0.4,
				muted: true,
				sourceSha256: sha
			}
		];
		const plan = buildFinalPlan(
			withAudio,
			approvedReview(),
			'media-compilation-test',
			'aimvs-weekly'
		);
		expect(plan.audioTracks).toEqual([
			{ id: 'vo', filePath: '/media/vo.wav', role: 'voiceover', volume: 1.2, duckMusic: true },
			{ id: 'bed', filePath: '/media/bed.wav', role: 'music', volume: 0.4, muted: true }
		]);
	});

	it('defaults the restored mastering true peak to -2 dBTP', () => {
		expect(createBlankFinalReview(draft()).audioMastering.truePeakDbtp).toBe(-2);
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
			localPath: '/artifacts/compilations/final/output.mp4',
			filePath: '/artifacts/compilations/final/output.mp4',
			durationSeconds: 119,
			playlistId: '<from saveCompilation response>',
			playlistDid: '<from saveCompilation response>'
		});
		// The handoff names the real path to walk (open a Showrunner session and
		// save/upload the handoff), never an invented tool id.
		const steps = handoff.steps.join(' ');
		expect(steps).not.toContain('showrunner_save_compilation');
		expect(steps).not.toContain('showrunner_upload_media');
		expect(steps).not.toMatch(/\bshowrunner_[a-z_]+\b/);
		expect(buildPlaylistHandoff(draft(), artifact, approvedReview(), 'aimvs-weekly')).toEqual(handoff);
		expect(handoff.publish).toBeUndefined();
	});

	it('exports publication as a separate intent without execution flags or a broadcaster override', () => {
		const review = approvedReview();
		review.playlist = {
			...review.playlist,
			publishToBroadcaster: true,
			channelId: 'channel-dev',
			broadcasterDid: 'did:webvh:dev.ocmeregistry.com:broadcaster:legacy'
		};
		const handoff = buildPlaylistHandoff(draft(), {
			outputPath: '/artifacts/wheel.mp4',
			sha256: 'b'.repeat(64),
			byteLength: 123456,
			totalDurationSeconds: 119.25
		}, review, 'aimvs-weekly');
		expect(handoff.saveCompilation.publishToBroadcaster).toBe(false);
		expect(handoff.saveCompilation).not.toHaveProperty('channelId');
		expect(handoff.saveCompilation).not.toHaveProperty('broadcasterDid');
		expect(handoff.publish).toEqual({
			operation: 'broadcast.publish_playlist',
			body: { playlistId: '<from saveCompilation response>', channelId: 'channel-dev' },
			idempotencyKey: `aimvs-wheel-${'b'.repeat(24)}-publish`
		});
	});
});

describe('persisted review resolution', () => {
	it('refuses an export whose draft never persisted a review', () => {
		expect(resolvePersistedFinalReview(undefined)).toMatchObject({
			ok: false,
			code: 'final_review_not_persisted'
		});
	});

	it('requires a submitted review to equal the persisted one', () => {
		const persisted = approvedReview();
		expect(resolvePersistedFinalReview(persisted)).toEqual({ ok: true, review: persisted });
		expect(resolvePersistedFinalReview(persisted, persisted)).toEqual({
			ok: true,
			review: persisted
		});
		const stale = { ...persisted, notes: 'different note' };
		expect(resolvePersistedFinalReview(persisted, stale)).toMatchObject({
			ok: false,
			code: 'final_review_stale'
		});
		expect(resolvePersistedFinalReview(persisted, { schemaVersion: 2 })).toMatchObject({
			ok: false,
			code: 'final_review_invalid'
		});
	});
});

describe('audio source custody', () => {
	function audioDraft() {
		const withAudio = draft();
		withAudio.audioTracks = [
			{ id: 'vo', role: 'voiceover', filePath: '/media/vo.wav', volume: 1 }
		];
		return withAudio;
	}

	it('blocks final export when an audio source never recorded a custody digest', () => {
		const readiness = evaluateFinalReview(audioDraft(), approvedReview());
		expect(readiness.ready).toBe(false);
		expect(readiness.blockers).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					code: 'finalization_source_digest_unrecorded',
					audioId: 'vo'
				})
			])
		);
	});

	it('classifies a recorded digest as ok or mismatched', () => {
		expect(audioSourceDigestVerdict({})).toBe('unrecorded');
		expect(audioSourceDigestVerdict({ sourceSha256: sha })).toBe('ok');
		expect(audioSourceDigestVerdict({ sourceSha256: sha }, sha)).toBe('ok');
		expect(audioSourceDigestVerdict({ sourceSha256: sha }, 'b'.repeat(64))).toBe('mismatch');
	});

	it('records a digest for a new save and never overwrites recorded custody', async () => {
		const recorded = await recordAudioSourceDigests(audioDraft(), async () => sha);
		expect(recorded.audioTracks[0].sourceSha256).toBe(sha);
		expect(evaluateFinalReview(recorded, approvedReview()).ready).toBe(true);

		const readDigest = vi.fn(async () => 'b'.repeat(64));
		const replayed = await recordAudioSourceDigests(recorded, readDigest);
		expect(readDigest).not.toHaveBeenCalled();
		expect(replayed).toBe(recorded);
	});
});

describe('origin attribution overlays and playlist handoff propagation', () => {
	const validOrigin = {
		originSource: 'nasa_av',
		originAgencyOrAuthor: 'NASA Goddard Space Flight Center',
		originTitle: 'Earthrise Archival Reel',
		originUrl: 'https://images.nasa.gov/details/earthrise-reel',
		originYear: 1968,
		licenseCode: 'US-GOV-PD' as const,
		licenseUrl: 'https://www.usa.gov/government-copyright',
		archiveIdentifier: 'NARA-255-EARTHRISE',
		custodianRole: 'archivist_custodian' as const
	};

	it('emits broadcast safe-area origin credit overlays at 1.2s-8.2s + 5s reprise and clamps <14s clips', () => {
		const archivalDraft = compilationDraftSchema.parse({
			...draft(),
			clips: [
				{
					...draft().clips[0],
					artist: '',
					handle: '',
					custodianName: 'archivist@ocme.example.com',
					durationSeconds: 60,
					originAttribution: validOrigin
				},
				{
					...draft().clips[1],
					artist: '',
					handle: '',
					durationSeconds: 10,
					originAttribution: { ...validOrigin, originYear: null, archiveIdentifier: 'SHORT-10S' }
				}
			]
		});
		const review = approvedReview();
		expect(evaluateFinalReview(archivalDraft, review).ready).toBe(true);

		const plan = buildFinalPlan(
			archivalDraft,
			review,
			`media-compilation-${'c'.repeat(32)}`,
			'aimvs-weekly'
		);
		expect(plan.segments[0].originOverlay).toMatchObject({
			headline: 'Earthrise Archival Reel',
			byline: 'NASA Goddard Space Flight Center · nasa_av (1968)',
			licenseLine: 'US-GOV-PD · NARA-255-EARTHRISE · CUSTODIAN archivist',
			safeArea: 'broadcast',
			position: 'bottom-left',
			box: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
			intervals: [
				{ kind: 'opening', startSeconds: 1.2, endSeconds: 8.2 },
				{ kind: 'closing', startSeconds: 55, endSeconds: 60 }
			]
		});
		expect(plan.segments[0].originOverlay?.licenseLine).not.toContain('@');

		const shortIntervals = plan.segments[1].originOverlay?.intervals ?? [];
		expect(shortIntervals).toHaveLength(2);
		expect(shortIntervals[0].startSeconds).toBeGreaterThanOrEqual(0);
		expect(shortIntervals[0].endSeconds).toBeLessThan(shortIntervals[1].startSeconds);
		expect(shortIntervals[1].endSeconds).toBeLessThanOrEqual(10);

		const handoff = buildPlaylistHandoff(
			archivalDraft,
			{
				outputPath: '/artifacts/compilations/final/output.mp4',
				sha256: 'b'.repeat(64),
				byteLength: 123456,
				totalDurationSeconds: 69.25
			},
			review,
			'aimvs-weekly'
		);
		expect(handoff.saveCompilation.items[0]).toMatchObject({
			title: 'Gold Hour',
			creatorName: 'NASA Goddard Space Flight Center',
			order: 1,
			originAttribution: validOrigin
		});
		expect(handoff.saveCompilation.items[0]).not.toHaveProperty('xHandle');
	});

	it('passes parseMediaCompilationRenderPlan with zero final_plan_invalid errors across fractional FFprobe durations', () => {
		const review = approvedReview();
		const compId = `media-compilation-${'d'.repeat(32)}`;
		for (const duration of [10.416667, 13.9996, 14.0006, 60.1236, 0.0004]) {
			const fractionalDraft = compilationDraftSchema.parse({
				...draft(),
				clips: [
					{
						...draft().clips[0],
						artist: '',
						handle: '',
						durationSeconds: duration,
						sourceDurationSeconds: Math.max(duration, 120),
						transitionToNext: undefined,
						originAttribution: validOrigin
					}
				]
			});
			const plan = buildFinalPlan(fractionalDraft, review, compId, 'aimvs-weekly');
			const parsed = parseMediaCompilationRenderPlan(plan);
			expect(parsed.success).toBe(true);
			if (duration <= 0.002) {
				expect(plan.segments[0].originOverlay).toBeUndefined();
			} else {
				const intervals = plan.segments[0].originOverlay?.intervals ?? [];
				expect(intervals.length).toBeGreaterThanOrEqual(1);
				for (const iv of intervals) {
					expect(iv.endSeconds).toBeLessThanOrEqual(duration);
				}
			}
		}
	});
});
