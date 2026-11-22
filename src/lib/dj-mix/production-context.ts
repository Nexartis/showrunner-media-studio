// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { djMixDuration, type DjMixDraft } from './contracts.ts';
import { productionDuration, productionProgramSeconds } from './production.ts';
import { compileDjMixMotionCoverage } from './motion-coverage.ts';
import { compileDjMixTransitionReview } from './transition-review.ts';
export interface ProductionContextOptions {
	chapterOffset?: number;
	chapterLimit?: number;
	includeSourceText?: boolean;
	annotationScope?: 'project' | 'chapters';
	annotationOffset?: number;
	annotationLimit?: number;
	includeTransitionReview?: boolean;
	transitionOffset?: number;
	transitionLimit?: number;
}
/** Read-only editorial context; never infers words/cues, grants approval, or submits jobs. */
export function compileDjMixProductionContext(
	draft: DjMixDraft,
	options: ProductionContextOptions = {}
) {
	const offset = options.chapterOffset ?? 0,
		limit = options.chapterLimit ?? 25;
	if (
		!Number.isSafeInteger(offset) ||
		offset < 0 ||
		!Number.isSafeInteger(limit) ||
		limit < 1 ||
		limit > 50
	)
		throw new Error('production_context_page_invalid');
	const annotationScope = options.annotationScope ?? 'project';
	if (annotationScope !== 'project' && annotationScope !== 'chapters')
		throw new Error('production_context_annotation_scope_invalid');
	const annotationOffset = options.annotationOffset ?? 0;
	const annotationLimit = options.annotationLimit ?? 256;
	if (
		!Number.isSafeInteger(annotationOffset) ||
		annotationOffset < 0 ||
		!Number.isSafeInteger(annotationLimit) ||
		annotationLimit < 1 ||
		annotationLimit > 256
	)
		throw new Error('production_context_annotation_page_invalid');
	const design = draft.production?.designContext,
		pre = draft.production?.program.prerollSeconds ?? 0;
	const tracks = draft.tracks.slice(offset, offset + limit),
		ids = new Set(tracks.map((t) => t.id));
	const lyrics = draft.production?.lyrics ?? [],
		notes = draft.production?.annotations ?? [];
	const issues: Array<{ code: string; message: string }> = [];
	if (!design)
		issues.push({
			code: 'design_context_missing',
			message: 'Save user direction and recurring character/reference choices before generation.'
		});
	else if (design.review !== 'confirmed')
		issues.push({
			code: 'design_context_unreviewed',
			message: 'Candidate design direction is not generation approval.'
		});
	if (lyrics.some((l) => l.review === 'candidate'))
		issues.push({
			code: 'lyric_timing_translation_unreviewed',
			message:
				'Use candidate words only as tentative broad motifs, never approved performed timing or translation.'
		});
	if (!design?.references.some((r) => r.selected))
		issues.push({
			code: 'reference_selection_pending',
			message: 'Available references are not automatically selected shot seeds.'
		});
	if (!draft.storyPlan?.beats.length)
		issues.push({
			code: 'story_beats_pending',
			message: 'No saved story beats; do not invent shots or confirmed cue locks.'
		});
	const pageLyrics = lyrics.filter((l) => ids.has(l.trackId));
	const scopedNotes =
		annotationScope === 'project'
			? notes
			: notes.filter((note) => {
					const start = productionProgramSeconds(draft.production!, note.startSeconds, note.clock);
					const end =
						note.endSeconds === undefined
							? start
							: productionProgramSeconds(draft.production!, note.endSeconds, note.clock);
					return tracks.some((track) => {
						const lo = track.startSeconds + pre,
							hi = track.endSeconds + pre;
						return end === start ? lo <= start && start < hi : start < hi && end > lo;
					});
				});

	const raw = {
		schema: 'aimvs-dj-mix-production-context/v1' as const,
		title: draft.title,
		artist: draft.artist,
		recording: {
			sources: draft.audio.sources.map((s) => ({
				id: s.id,
				sha256: s.sha256,
				byteLength: s.byteLength,
				durationSeconds: s.durationSeconds,
				startOffsetSeconds: s.startOffsetSeconds
			})),
			durationSeconds: djMixDuration(draft),
			normalize: draft.audio.normalize
		},
		clock: {
			recordingZeroProgramSeconds: pre,
			recordingDurationSeconds: djMixDuration(draft),
			programDurationSeconds: productionDuration(draft.production, djMixDuration(draft))
		},
		pagination: {
			chapterOffset: offset,
			chapterLimit: limit,
			totalChapters: draft.tracks.length,
			returnedChapters: tracks.length,
			hasMore: offset + tracks.length < draft.tracks.length,
			sourceTextIncluded: options.includeSourceText === true
		},
		chapters: tracks.map((t) => ({
			id: t.id,
			index: t.index,
			title: t.title,
			artist: t.artist,
			startSeconds: t.startSeconds,
			endSeconds: t.endSeconds,
			programStartSeconds: t.startSeconds + pre,
			programEndSeconds: t.endSeconds + pre,
			intention: design?.chapterIntentions.find((i) => i.trackId === t.id) ?? null,
			sourceContext: t.libraryTrackRef
				? {
						libraryId: t.libraryTrackRef.libraryId,
						trackId: t.libraryTrackRef.trackId,
						versionId: t.libraryTrackRef.versionId,
						sourceSha256: t.libraryTrackRef.sourceSha256,
						snapshotSha256: t.libraryTrackRef.snapshotSha256,
						sourceRevision: t.libraryTrackRef.sourceRevision,
						originalTitle: t.libraryTrackRef.snapshot.title,
						genre: t.libraryTrackRef.snapshot.genre,
						promptCharacters: t.libraryTrackRef.snapshot.prompt.length,
						lyricCharacters: t.libraryTrackRef.snapshot.lyrics.length,
						prompt: options.includeSourceText ? t.libraryTrackRef.snapshot.prompt : null,
						lyrics: options.includeSourceText ? t.libraryTrackRef.snapshot.lyrics : null
					}
				: null
		})),
		motionCoverage: compileDjMixMotionCoverage(draft),
		...(options.includeTransitionReview && {
			transitionReview: compileDjMixTransitionReview(draft, {
				offset: options.transitionOffset,
				limit: options.transitionLimit
			})
		}),
		designContext: design ?? null,
		story: draft.storyPlan
			? {
					sourceSha256: draft.storyPlan.sourceSha256,
					direction: draft.storyPlan.direction,
					continuity: draft.storyPlan.continuity,
					totalBeats: draft.storyPlan.beats.length,
					beats: draft.storyPlan.beats.filter((b) => ids.has(b.trackId))
				}
			: null,
		lyrics: {
			enabled: draft.production?.lyricsEnabled ?? true,
			totalEvents: lyrics.length,
			candidateEvents: lyrics.filter((l) => l.review === 'candidate').length,
			confirmedEvents: lyrics.filter((l) => l.review === 'confirmed').length,
			returnedEvents: pageLyrics.slice(0, 256),
			eventLimit: 256,
			eventsTruncated: pageLyrics.length > 256,
			timingIsRecordingRelative: true
		},
		annotations: {
			total: notes.length,
			candidate: notes.filter((n) => n.review === 'candidate').length,
			confirmed: notes.filter((n) => n.review === 'confirmed').length,
			scope: annotationScope,
			matchingScope: scopedNotes.length,
			offset: annotationOffset,
			items: scopedNotes.slice(annotationOffset, annotationOffset + annotationLimit),
			limit: annotationLimit,
			hasMore: annotationOffset + annotationLimit < scopedNotes.length,
			nextOffset:
				annotationOffset + annotationLimit < scopedNotes.length
					? annotationOffset + annotationLimit
					: null,
			truncated: annotationOffset > 0 || scopedNotes.length > annotationLimit
		},
		musicalTiming: draft.musicalTiming
			? {
					sourceSha256: draft.musicalTiming.sourceSha256,
					segmentCount: draft.musicalTiming.segments.length,
					markerCount: draft.musicalTiming.markers.length,
					confirmedMarkerCount: draft.musicalTiming.markers.filter((m) => m.review === 'confirmed')
						.length,
					markers: draft.musicalTiming.markers.slice(0, 256),
					markersTruncated: draft.musicalTiming.markers.length > 256
				}
			: null,
		designBrief: {
			status: 'candidate' as const,
			direction: design?.universe || draft.storyPlan?.direction || '',
			tone: design?.tone || '',
			visualStyle: design?.visualStyle || '',
			continuity: design?.continuity || draft.storyPlan?.continuity || '',
			lyricApproach: design?.lyricApproach ?? 'motif-led',
			guidance:
				design?.lyricApproach === 'literal'
					? 'Literal lyric imagery requires reviewed words and timing. Do not invent words or cue locks.'
					: 'Follow broad emotional story and a few recurring motifs. Leave room for playful motion; avoid illustrating every lyric or treating uncertain words as facts.',
			execution:
				'Choose a specific seed, compile saved story/recipe, check live APIs, quote cost and obtain required generation authorization before submission. This context submits nothing.'
		},
		issues,
		approvedForGeneration: false as const
	};
	const redactions: Array<{ field: string; reason: string }> = [];
	function clean<T>(value: T, path: string): T {
		if (typeof value === 'string') {
			let text: string = value;
			const patterns: Array<[RegExp, string]> = [
				[
					/(?:file:\/\/[^\r\n"'<>]+|\/(?:Users|Volumes)\/[^\r\n"'<>]+|[A-Za-z]:\\Users\\[^\r\n"'<>]+)/g,
					'private_path'
				],
				[
					/(?:Bearer\s+[A-Za-z0-9._-]{20,}|sk-[A-Za-z0-9_-]{20,}|(?:api[_-]?key|password|access[_-]?token)\s*[:=]\s*[^\s,;]+)/gi,
					'credential_pattern'
				]
			];
			for (const [pattern, reason] of patterns) {
				if (pattern.test(text)) {
					pattern.lastIndex = 0;
					text = text.replace(pattern, '[omitted]');
					redactions.push({ field: path, reason });
				}
			}
			if (text.length > 12000) {
				text = text.slice(0, 12000);
				redactions.push({ field: path, reason: 'text_length_bound_12000' });
			}
			return text as T;
		}
		if (Array.isArray(value)) return value.map((v, i) => clean(v, path + '.' + i)) as T;
		if (value && typeof value === 'object')
			return Object.fromEntries(
				Object.entries(value).map(([k, v]) => [k, clean(v, path + '.' + k)])
			) as T;
		return value;
	}
	return { ...clean(raw, 'context'), redactions };
}
export type DjMixProductionContext = ReturnType<typeof compileDjMixProductionContext>;
