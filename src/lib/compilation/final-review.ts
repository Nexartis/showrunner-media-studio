// SPDX-License-Identifier: MIT
import {
	compilationDuration,
	finalReviewSchema,
	type CompilationDraft,
	type FinalReview
} from './draft';
import { safeAreaGuide } from '../finishing/safe-areas';
import type {
	MediaCompilationAudioTrackInput,
	MediaCompilationRenderPlan
} from '../media/compilation';
import {
	computeOriginCreditOverlayIntervals,
	formatOriginAttributionCredit,
	validateOriginAttribution,
	type CanonicalOriginAttribution
} from '../origin-attribution';

/**
 * Structural equality for schema-parsed review values. This module is
 * imported by the browser as well as the server, so it must not depend on
 * node:util (a Node-only builtin).
 */
function structurallyEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((item, index) => structurallyEqual(item, b[index]));
	}
	if (typeof a === 'object') {
		const left = a as Record<string, unknown>;
		const right = b as Record<string, unknown>;
		const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
		const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
		if (leftKeys.length !== rightKeys.length) return false;
		return leftKeys.every(
			(key) => Object.hasOwn(right, key) && structurallyEqual(left[key], right[key])
		);
	}
	return false;
}

export type PersistedFinalReviewResolution =
	| { ok: true; review: FinalReview }
	| {
			ok: false;
			code: 'final_review_not_persisted' | 'final_review_invalid' | 'final_review_stale';
			message: string;
	  };

/**
 * One resolution rule for every export path. An export never accepts a review
 * the draft did not persist, and a submitted review must equal the persisted
 * one exactly. HTTP and the MCP control plane both call this so they cannot
 * drift.
 */
export function resolvePersistedFinalReview(
	persisted: unknown,
	submitted?: unknown
): PersistedFinalReviewResolution {
	const stored = finalReviewSchema.safeParse(persisted);
	if (!stored.success) {
		return {
			ok: false,
			code: 'final_review_not_persisted',
			message: 'Save the final review on the draft revision before exporting.'
		};
	}
	if (submitted !== undefined) {
		const parsed = finalReviewSchema.safeParse(submitted);
		if (!parsed.success) {
			return { ok: false, code: 'final_review_invalid', message: parsed.error.message };
		}
		if (!structurallyEqual(parsed.data, stored.data)) {
			return {
				ok: false,
				code: 'final_review_stale',
				message: 'The submitted review differs from the saved draft review. Save and reload.'
			};
		}
	}
	return { ok: true, review: stored.data };
}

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
		| 'finalization_source_digest_unrecorded'
		| 'origin_attribution_invalid'
		| 'no_clips';
	message: string;
	clipId?: string;
	audioId?: string;
	reason?: string;
}

export type AudioSourceDigestVerdict = 'ok' | 'unrecorded' | 'mismatch';

/**
 * One custody rule for audio sources. A track with no recorded digest can
 * never finalize on existence alone; a recorded digest must equal the bytes on
 * disk. `actualSha256` is omitted when the caller has only checked existence.
 */
export function audioSourceDigestVerdict(
	track: { sourceSha256?: string },
	actualSha256?: string
): AudioSourceDigestVerdict {
	if (!track.sourceSha256) return 'unrecorded';
	if (actualSha256 === undefined) return 'ok';
	return actualSha256 === track.sourceSha256 ? 'ok' : 'mismatch';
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
			originAttribution?: CanonicalOriginAttribution;
		}>;
		status: 'approved';
		publishToBroadcaster: false;
		idempotencyKey: string;
	};
	wheelUpload: {
		kind: 'show_reel';
		localPath: string;
		/** @deprecated Compatibility alias for existing handoff readers. */
		filePath: string;
		title: string;
		durationSeconds: number;
		playlistId: '<from saveCompilation response>';
		playlistDid: '<from saveCompilation response>';
		idempotencyKey: string;
	};
	publish?: {
		operation: 'broadcast.publish_playlist';
		body: {
			playlistId: '<from saveCompilation response>';
			channelId?: string;
		};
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
			truePeakDbtp: -2,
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
	for (const track of draft.audioTracks) {
		if (audioSourceDigestVerdict(track) === 'unrecorded') {
			blockers.push({
				code: 'finalization_source_digest_unrecorded',
				message: `Audio source ${track.id} has no recorded custody digest. Re-save the draft before final export.`,
				audioId: track.id
			});
		}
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
		if (clip.originAttribution != null) {
			const originCheck = validateOriginAttribution(clip.originAttribution);
			if (!originCheck.ok) {
				blockers.push({
					code: 'origin_attribution_invalid',
					message: `Invalid origin attribution: ${originCheck.error}`,
					clipId: clip.id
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
	const broadcastSafeBox = safeAreaGuide('broadcast').box;
	let cumulative = 0;
	const segments = draft.clips.map((clip, index) => {
		const priorTransitionDuration =
			index === 0 ? 0 : (draft.clips[index - 1].transitionToNext?.durationSeconds ?? 0);
		const start = index === 0 ? 0 : Math.max(0, cumulative - priorTransitionDuration);
		const end = start + clip.durationSeconds;
		cumulative = end;
		const byline = [clip.artist, clip.handle].filter(Boolean).join('\n');
		let originOverlay: MediaCompilationRenderPlan['segments'][number]['originOverlay'];
		if (clip.originAttribution != null) {
			const validated = validateOriginAttribution(clip.originAttribution);
			if (!validated.ok) {
				throw new Error(`origin_attribution_invalid:${clip.id}:${validated.error}`);
			}
			const rawCustodian =
				clip.custodianName ??
				(typeof clip.metadataEvidence?.custodianName === 'string'
					? clip.metadataEvidence.custodianName
					: undefined) ??
				(clip.artist.trim() ? clip.artist : undefined);
			const credit = formatOriginAttributionCredit(validated.originAttribution, rawCustodian);
			const intervals = computeOriginCreditOverlayIntervals(clip.durationSeconds);
			if (intervals.length > 0) {
				originOverlay = {
					headline: credit.headline,
					byline: credit.byline,
					licenseLine: credit.licenseLine,
					safeArea: 'broadcast',
					position: 'bottom-left',
					box: { ...broadcastSafeBox },
					intervals
				};
			}
		}
		return {
			index,
			id: clip.id,
			title: clip.title,
			creatorDid: clip.creatorDid,
			filePath: clip.filePath,
			startTime: Number(start.toFixed(3)),
			endTime: Number(end.toFixed(3)),
			durationSeconds: clip.durationSeconds,
			...(originOverlay ? { originOverlay } : {}),
			...(!originOverlay && review.overlays.mode === 'add-labels'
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

	// `muted` is draft-only custody intent, not part of the shared render-plan
	// interface yet; the native renderer honours it structurally when present.
	type PlanAudioTrack = MediaCompilationAudioTrackInput & { muted?: boolean };
	const audioTracks: PlanAudioTrack[] = draft.audioTracks.map((track) => ({
		id: track.id,
		filePath: track.filePath,
		role: track.role,
		volume: track.volume,
		...(track.muted !== undefined ? { muted: track.muted } : {}),
		...(track.duckMusic !== undefined ? { duckMusic: track.duckMusic } : {})
	}));

	const rawTotalDuration = compilationDuration(draft);
	return {
		compilationId,
		projectId,
		title: review.playlist.title || draft.title,
		transitionType: 'circlecrop',
		transitionDurationSeconds: 0.75,
		totalDurationSeconds:
			rawTotalDuration > 0 ? Math.max(0.001, Number(rawTotalDuration.toFixed(3))) : 0,
		encoder: review.audioMastering.encoder,
		loudnessNormalize: review.audioMastering.loudnessNormalize,
		targetLufs: review.audioMastering.targetLufs,
		truePeakDbtp: review.audioMastering.truePeakDbtp,
		targetStandard: review.audioMastering.targetStandard,
		...(audioTracks.length > 0 ? { audioTracks } : {}),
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
			items: draft.clips.map((clip, index) => {
				const resolvedHandle = clip.handle
					? clip.handle.replace(/^X:\s*/, '')
					: clip.xHandle
						? clip.xHandle
						: '';
				return {
					title: clip.title,
					creatorName: clip.artist || clip.originAttribution?.originAgencyOrAuthor || '',
					order: index + 1,
					...(resolvedHandle ? { xHandle: resolvedHandle } : {}),
					...(clip.originAttribution ? { originAttribution: clip.originAttribution } : {})
				};
			}),
			status: 'approved',
			publishToBroadcaster: false,
			idempotencyKey
		},
		wheelUpload: {
			kind: 'show_reel',
			localPath: artifact.outputPath,
			filePath: artifact.outputPath,
			title: review.playlist.title || draft.title,
			durationSeconds: Math.max(1, Math.floor(artifact.totalDurationSeconds)),
			playlistId: '<from saveCompilation response>',
			playlistDid: '<from saveCompilation response>',
			idempotencyKey: `${idempotencyKey}-wheel`
		},
		...(review.playlist.publishToBroadcaster
			? {
					publish: {
						operation: 'broadcast.publish_playlist' as const,
						body: {
							playlistId: '<from saveCompilation response>' as const,
							...(review.playlist.channelId ? { channelId: review.playlist.channelId } : {})
						},
						idempotencyKey: `${idempotencyKey}-publish`
					}
				}
			: {}),
		steps: [
			'Open a Showrunner session and save the playlist handoff (saveCompilation); it matches the rundown and saves the OCME playlist.',
			'Confirm the saved playlist is approved and read playlistId and playlistDid from the save response.',
			'Upload and link the verified wheel with wheelUpload.localPath and both returned IDs. Confirm the link and wait for HLS readiness.',
			...(review.playlist.publishToBroadcaster
				? ['Execute the separate publish request for that playlist and verify its exact Broadcast DID receipt before reporting publication.']
				: [])
		]
	};
}
