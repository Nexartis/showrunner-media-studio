// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import {
	compilationDuration,
	type CompilationDraft,
	type FinalReview
} from './draft';
import type { MediaCompilationRenderPlan } from '../media/compilation';

export interface FinalReviewBlocker {
	code:
		| 'final_review_missing'
		| 'operator_approval_missing'
		| 'curator_approval_missing'
		| 'operator_needs_work'
		| 'curator_needs_work'
		| 'hold_unresolved'
		| 'transition_invalid'
		| 'playlist_title_required'
		| 'audio_target_invalid'
		| 'no_clips';
	message: string;
	clipId?: string;
	reason?: string;
}

export interface FinalReviewReadiness {
	ready: boolean;
	blockers: FinalReviewBlocker[];
	holdCount: number;
	unresolvedHoldCount: number;
	operatorApproved: boolean;
	curatorApproved: boolean;
}

export interface FinalArtifact {
	artifactUri?: string;
	outputPath: string;
	sha256: string;
	byteLength: number;
	totalDurationSeconds: number;
}

export interface ShowrunnerPlaylistHandoff {
	schema: 'aimvs-showrunner-playlist-handoff/v1';
	compilation: {
		projectId: string;
		title: string;
		durationSeconds: number;
		artifact: FinalArtifact;
	};
	saveCompilation: {
		title: string;
		description: string;
		genre: string;
		items: Array<{
			title: string;
			creatorName: string;
			order: number;
			xHandle?: string;
		}>;
		status: 'approved';
		publishToBroadcaster: boolean;
		channelId?: string;
		broadcasterDid?: string;
		idempotencyKey: string;
	};
	wheelUpload: {
		kind: 'show_reel';
		filePath: string;
		title: string;
		playlistId: '<from saveCompilation response>';
		playlistDid: '<from saveCompilation response>';
		idempotencyKey: string;
	};
	steps: string[];
}

export function createBlankFinalReview(draft: CompilationDraft): FinalReview {
	return {
		schemaVersion: 1,
		operator: {
			role: 'operator',
			reviewerName: 'Operator',
			decision: 'pending',
			note: '',
			decidedAt: null
		},
		curator: {
			role: 'curator',
			reviewerName: 'Curator',
			decision: 'pending',
			note: '',
			decidedAt: null
		},
		holdResolutions: [],
		audioMastering: {
			loudnessNormalize: draft.loudnessNormalize,
			targetLufs: -14,
			targetStandard: 'streaming',
			truePeakDbtp: -1,
			encoder: draft.encoder
		},
		overlays: {
			mode: 'preserve-source',
			position: 'bottom-left',
			showPremiere: true
		},
		playlist: {
			title: draft.title,
			description: '',
			genre: 'AI Music Video',
			publishToBroadcaster: false
		},
		notes: ''
	};
}

export function resolveAllHolds(
	draft: CompilationDraft,
	review: FinalReview,
	resolvedBy: 'operator' | 'curator',
	note = 'Resolved during final review'
): FinalReview {
	const resolvedAt = new Date().toISOString();
	const existing = new Set(
		review.holdResolutions.map((row) => `${row.clipId}\u0000${row.reason}`)
	);
	const next = [...review.holdResolutions];
	for (const clip of draft.clips) {
		for (const reason of clip.holdReasons ?? []) {
			const key = `${clip.id}\u0000${reason}`;
			if (existing.has(key)) continue;
			existing.add(key);
			next.push({ clipId: clip.id, reason, resolvedBy, note, resolvedAt });
		}
	}
	return { ...review, holdResolutions: next };
}

export function evaluateFinalReview(
	draft: CompilationDraft,
	review: FinalReview | null | undefined
): FinalReviewReadiness {
	const blockers: FinalReviewBlocker[] = [];
	if (!draft.clips.length) {
		blockers.push({ code: 'no_clips', message: 'The compilation has no clips.' });
	}
	if (!review) {
		blockers.push({
			code: 'final_review_missing',
			message: 'Record Operator and Curator approval before final export.'
		});
		return {
			ready: false,
			blockers,
			holdCount: countHolds(draft),
			unresolvedHoldCount: countHolds(draft),
			operatorApproved: false,
			curatorApproved: false
		};
	}

	if (review.operator.decision !== 'approved') {
		blockers.push({
			code:
				review.operator.decision === 'needs_work'
					? 'operator_needs_work'
					: 'operator_approval_missing',
			message:
				review.operator.decision === 'needs_work'
					? 'Operator marked the compilation as needing work.'
					: 'Operator approval is required.'
		});
	}
	if (review.curator.decision !== 'approved') {
		blockers.push({
			code:
				review.curator.decision === 'needs_work'
					? 'curator_needs_work'
					: 'curator_approval_missing',
			message:
				review.curator.decision === 'needs_work'
					? 'Curator marked the compilation as needing work.'
					: 'Curator approval is required.'
		});
	}
	if (!review.playlist.title.trim()) {
		blockers.push({
			code: 'playlist_title_required',
			message: 'The OCME playlist needs a title before the wheel can be handed off.'
		});
	}
	if (
		!Number.isFinite(review.audioMastering.targetLufs) ||
		review.audioMastering.targetLufs < -30 ||
		review.audioMastering.targetLufs > -9
	) {
		blockers.push({
			code: 'audio_target_invalid',
			message: 'The mastering target must be between -30 and -9 LUFS.'
		});
	}

	const resolved = new Set(
		review.holdResolutions.map((row) => `${row.clipId}\u0000${row.reason}`)
	);
	let holdCount = 0;
	let unresolvedHoldCount = 0;
	for (const clip of draft.clips) {
		const reasons = clip.holdReasons ?? [];
		holdCount += reasons.length;
		for (const reason of reasons) {
			if (!resolved.has(`${clip.id}\u0000${reason}`)) {
				unresolvedHoldCount += 1;
				blockers.push({
					code: 'hold_unresolved',
					message: `Hold remains: ${reason}`,
					clipId: clip.id,
					reason
				});
			}
		}
		if (clip.transitionToNext) {
			const next = draft.clips[draft.clips.indexOf(clip) + 1];
			if (!next || clip.transitionToNext.durationSeconds >= Math.min(clip.durationSeconds, next.durationSeconds)) {
				blockers.push({
					code: 'transition_invalid',
					message: 'Transition duration must fit both clips and cannot be on the last clip.',
					clipId: clip.id
				});
			}
		}
	}

	return {
		ready: blockers.length === 0,
		blockers,
		holdCount,
		unresolvedHoldCount,
		operatorApproved: review.operator.decision === 'approved',
		curatorApproved: review.curator.decision === 'approved'
	};
}

function countHolds(draft: CompilationDraft): number {
	return draft.clips.reduce((sum, clip) => sum + (clip.holdReasons?.length ?? 0), 0);
}

export function buildFinalPlan(
	draft: CompilationDraft,
	review: FinalReview,
	compilationId: string,
	projectId: string
): MediaCompilationRenderPlan {
	let cumulative = 0;
	const segments = draft.clips.map((clip, index) => {
		const priorTransitionDuration =
			index === 0 ? 0 : (draft.clips[index - 1].transitionToNext?.durationSeconds ?? 0);
		const start = index === 0 ? 0 : Math.max(0, cumulative - priorTransitionDuration);
		const end = start + clip.durationSeconds;
		cumulative = end;
		const byline = [clip.artist, clip.handle].filter(Boolean).join('\n');
		return {
			index,
			id: clip.id,
			title: clip.title,
			creatorDid: clip.creatorDid,
			filePath: clip.filePath,
			startTime: Number(start.toFixed(3)),
			endTime: Number(end.toFixed(3)),
			durationSeconds: clip.durationSeconds,
			...(review.overlays.mode === 'add-labels'
				? {
						label: {
							headline: clip.title,
							...(byline ? { byline } : {}),
							position: review.overlays.position,
							isPremiere: review.overlays.showPremiere ? Boolean(clip.isPremiere) : false
						}
					}
				: {}),
			...(index < draft.clips.length - 1 && clip.transitionToNext
				? { transitionToNext: clip.transitionToNext }
				: {})
		};
	});

	return {
		compilationId,
		projectId,
		title: review.playlist.title || draft.title,
		transitionType: 'circlecrop',
		transitionDurationSeconds: 0.75,
		totalDurationSeconds: Number(compilationDuration(draft).toFixed(3)),
		encoder: review.audioMastering.encoder,
		loudnessNormalize: review.audioMastering.loudnessNormalize,
		targetLufs: review.audioMastering.targetLufs,
		targetStandard: review.audioMastering.targetStandard,
		segments
	};
}

export function buildPlaylistHandoff(
	draft: CompilationDraft,
	artifact: FinalArtifact,
	review: FinalReview,
	projectId: string
): ShowrunnerPlaylistHandoff {
	const idempotencyKey = `aimvs-wheel-${artifact.sha256.slice(0, 24)}`;
	return {
		schema: 'aimvs-showrunner-playlist-handoff/v1',
		compilation: {
			projectId,
			title: review.playlist.title || draft.title,
			durationSeconds: Number(compilationDuration(draft).toFixed(3)),
			artifact
		},
		saveCompilation: {
			title: review.playlist.title || draft.title,
			description: review.playlist.description,
			genre: review.playlist.genre,
			items: draft.clips.map((clip, index) => ({
				title: clip.title,
				creatorName: clip.artist,
				order: index + 1,
				...(clip.handle ? { xHandle: clip.handle.replace(/^X:\s*/, '') } : {})
			})),
			status: 'approved',
			publishToBroadcaster: review.playlist.publishToBroadcaster,
			...(review.playlist.channelId ? { channelId: review.playlist.channelId } : {}),
			...(review.playlist.broadcasterDid
				? { broadcasterDid: review.playlist.broadcasterDid }
				: {}),
			idempotencyKey
		},
		wheelUpload: {
			kind: 'show_reel',
			filePath: artifact.outputPath,
			title: review.playlist.title || draft.title,
			playlistId: '<from saveCompilation response>',
			playlistDid: '<from saveCompilation response>',
			idempotencyKey: `${idempotencyKey}-wheel`
		},
		steps: [
			'Call showrunner_save_compilation with saveCompilation; it matches the rundown and saves the OCME playlist.',
			'Read playlistId and playlistDid from the saveCompilation response.',
			'Call showrunner_upload_media with wheelUpload, substituting the returned playlistId and playlistDid.',
			'If publishToBroadcaster is true, the same saveCompilation call publishes the approved HLS-ready program to its channel.'
		]
	};
}
