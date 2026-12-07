// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';
import type { DjMixDraft } from './contracts.ts';
import { compileVisualRecipe, type LibraryTrackRef } from './visual-recipe.ts';

const text = z.string().max(20000);
export const storyBeatSchema = z
	.object({
		id: z.string().min(1).max(80),
		title: z.string().max(300),
		trackId: z.string().min(1).max(80),
		startSeconds: z.number().finite().min(0),
		endSeconds: z.number().finite().positive(),
		prompt: text,
		startState: text,
		endState: text,
		camera: text,
		continuityMode: z.enum(['independent', 'continue', 'bridge']),
		review: z.enum(['candidate', 'confirmed']),
		startCueId: z.string().min(1).max(80).optional(),
		endCueId: z.string().min(1).max(80).optional(),
		lyricExcerpt: z.string().max(4000).optional(),
		lyricCueId: z.string().min(1).max(80).optional()
	})
	.strict()
	.refine((b) => b.endSeconds > b.startSeconds, {
		message: 'Story beat end must follow its start',
		path: ['endSeconds']
	});
export const storyPlanSchema = z
	.object({
		sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
		direction: text,
		continuity: text,
		beats: z.array(storyBeatSchema).max(500)
	})
	.strict()
	.superRefine((plan, ctx) => {
		const ids = new Set<string>();
		for (const [i, beat] of plan.beats.entries()) {
			if (ids.has(beat.id))
				ctx.addIssue({
					code: 'custom',
					path: ['beats', i, 'id'],
					message: 'Duplicate story beat id'
				});
			ids.add(beat.id);
		}
	});
export type StoryPlan = z.infer<typeof storyPlanSchema>;
export type StoryBeat = z.infer<typeof storyBeatSchema>;
export interface StoryIssue {
	code: string;
	message: string;
	severity: 'warning' | 'blocker';
	beatId?: string;
}
export interface CompiledStoryBeat extends StoryBeat {
	startFrame: number;
	endFrame: number;
	startErrorSeconds: number;
	endErrorSeconds: number;
	durationSeconds: number;
	ready: boolean;
	issues: StoryIssue[];
	context?: LibraryTrackRef;
}
export interface DjMixStoryCompilation {
	schema: 'aimvs-dj-mix-story-compilation/v1';
	sourceSha256: string;
	durationSeconds: number;
	outputFps: number;
	ready: boolean;
	issues: StoryIssue[];
	beats: CompiledStoryBeat[];
}
/** Pure shared operator/agent planner. Compiles text and frame targets; never infers musical truth or submits jobs. */
export function compileDjMixStory(
	draft: DjMixDraft & { storyPlan?: StoryPlan }
): DjMixStoryCompilation {
	const source = draft.audio.sources[0];
	const last = draft.audio.sources.at(-1);
	const duration = last ? last.startOffsetSeconds + last.durationSeconds : 0;
	const result: DjMixStoryCompilation = {
		schema: 'aimvs-dj-mix-story-compilation/v1',
		sourceSha256: source?.sha256 ?? '',
		durationSeconds: duration,
		outputFps: draft.output.fps,
		ready: false,
		issues: [],
		beats: []
	};
	const issue = (
		code: string,
		message: string,
		severity: StoryIssue['severity'] = 'blocker',
		beatId?: string
	): StoryIssue => {
		const value = { code, message, severity, ...(beatId ? { beatId } : {}) };
		result.issues.push(value);
		return value;
	};
	if (draft.audio.sources.length !== 1 || source?.startOffsetSeconds !== 0)
		issue(
			'story_single_master_required',
			'Story timing requires one continuous recording as the master clock.'
		);
	const parsed = storyPlanSchema.safeParse(draft.storyPlan);
	if (!parsed.success) {
		issue('story_plan_required', 'Create a valid story plan for this recording.');
		return result;
	}
	const plan = parsed.data;
	if (plan.sourceSha256 !== source.sha256)
		issue(
			'story_source_changed',
			'This story belongs to a different recording. Rebind and review its timing.'
		);
	if (!plan.direction.trim()) issue('story_direction_required', 'Add the shared visual direction.');
	if (!plan.beats.length) issue('story_beats_required', 'Add at least one story beat.');
	const timing =
		draft.musicalTiming?.sourceSha256 === source.sha256 ? draft.musicalTiming : undefined;
	if (draft.musicalTiming && !timing)
		issue(
			'story_timing_source_changed',
			'The musical timing map belongs to a different recording.'
		);
	if (plan.beats.length && plan.beats[0].startSeconds > 1e-6)
		issue('story_leading_gap', 'The opening of this recording has no story beat.', 'warning');
	if (plan.beats.length && plan.beats.at(-1)!.endSeconds < duration - 1e-6)
		issue('story_trailing_gap', 'The end of this recording has no story beat.', 'warning');
	const globalBlockers = result.issues.filter((i) => i.severity === 'blocker');
	let previous: StoryBeat | undefined;
	for (const beat of plan.beats) {
		const problems: StoryIssue[] = [...globalBlockers];
		const add = (code: string, message: string, severity: StoryIssue['severity'] = 'blocker') => {
			problems.push(issue(code, message, severity, beat.id));
		};
		const track = draft.tracks.find((t) => t.id === beat.trackId);
		if (!track) add('story_track_missing', 'Select an existing mix track for this story beat.');
		if (beat.review !== 'confirmed')
			add('story_review_required', 'Review this story beat before using it for generation.');
		if (!beat.title.trim()) add('story_title_required', 'Name this story beat.');
		if (!beat.prompt.trim()) add('story_prompt_required', 'Describe the action or transformation.');
		if (beat.endSeconds > duration + 1e-6)
			add('story_range_outside_recording', 'The story beat extends beyond the recording.');
		if (previous && beat.startSeconds < previous.endSeconds - 1e-6)
			add(
				'story_overlap',
				'Story beats must be in time order without overlapping; use a bridge beat for a transition.'
			);
		if (previous && beat.startSeconds > previous.endSeconds + 1e-6)
			add('story_gap', 'This plan leaves an audio interval without a story beat.', 'warning');
		if (
			track &&
			(beat.startSeconds < track.startSeconds - 1e-6 || beat.endSeconds > track.endSeconds + 1e-6)
		)
			add(
				'story_crosses_track_range',
				'This beat crosses its selected track range. Review the mix overlap and source context.',
				'warning'
			);
		const boundary = (side: 'start' | 'end', seconds: number, cueId?: string) => {
			if (!cueId && (Math.abs(seconds) <= 1e-6 || Math.abs(seconds - duration) <= 1e-6)) return;
			if (!cueId) {
				add('story_cue_required', 'Choose a confirmed musical cue for the ' + side + ' boundary.');
				return;
			}
			const cue = timing?.markers.find((m) => m.id === cueId);
			if (!cue || cue.review !== 'confirmed') {
				add(
					'story_cue_unconfirmed',
					'The ' + side + ' cue is missing or has not been confirmed against this recording.'
				);
				return;
			}
			if (Math.abs(cue.timeSeconds - seconds) > 0.000001)
				add(
					'story_cue_moved',
					'The ' + side + ' cue moved. Update this beat to the cue’s exact time.'
				);
		};
		boundary('start', beat.startSeconds, beat.startCueId);
		boundary('end', beat.endSeconds, beat.endCueId);
		if (beat.continuityMode !== 'independent') {
			if (!previous)
				add('story_parent_required', 'A continuation or bridge needs a preceding story beat.');
			else if (Math.abs(previous.endSeconds - beat.startSeconds) > 1e-6)
				add(
					'story_parent_gap',
					'A continuation must begin exactly where its preceding story beat ends.'
				);
			if (!beat.startState.trim() || !beat.endState.trim())
				add(
					'story_states_required',
					'Describe the opening and destination states for a continuation or bridge.'
				);
		}
		const context = track?.libraryTrackRef;
		if (!context)
			add(
				'story_source_context_missing',
				'Link the exact source track version to preserve its music prompt and lyrics.'
			);
		if (beat.lyricExcerpt?.trim()) {
			if (!context?.snapshot.lyrics.includes(beat.lyricExcerpt.trim()))
				add(
					'story_lyric_not_in_source',
					'The lyric excerpt is absent from the linked track’s saved lyrics.'
				);
			const cue = timing?.markers.find((m) => m.id === beat.lyricCueId);
			if (
				!cue ||
				cue.review !== 'confirmed' ||
				cue.timeSeconds < beat.startSeconds ||
				cue.timeSeconds >= beat.endSeconds
			)
				add(
					'story_lyric_cue_required',
					'Choose a confirmed vocal cue within this beat before synchronizing a lyric.'
				);
		}
		const snapshot = context?.snapshot;
		const compiled = compileVisualRecipe({
			recipe: {
				prompt: [
					plan.direction,
					plan.continuity ? 'Continuity anchors: ' + plan.continuity : '',
					beat.prompt,
					beat.startState ? 'Opening state: ' + beat.startState : '',
					beat.endState ? 'Destination state: ' + beat.endState : '',
					beat.camera ? 'Camera: ' + beat.camera : ''
				]
					.filter(Boolean)
					.join('\n\n'),
				negativePrompt: '',
				providerId: 'story',
				modelId: 'story'
			},
			track: track
				? {
						title: track.title,
						artist: track.artist,
						genre: snapshot?.genre ?? draft.genre,
						bpm: track.bpm ?? snapshot?.bpm,
						key: track.key ?? snapshot?.key,
						musicPrompt: snapshot?.prompt,
						lyrics: snapshot?.lyrics
					}
				: undefined,
			project: { title: draft.title }
		});
		for (const error of compiled.errors) add('story_binding_invalid', error);
		const startFrame = Math.round(beat.startSeconds * draft.output.fps);
		const endFrame = Math.round(beat.endSeconds * draft.output.fps);
		if (endFrame <= startFrame)
			add('story_range_below_frame', 'This beat is shorter than an output frame.');
		result.beats.push({
			...beat,
			prompt: compiled.prompt ?? '',
			startFrame,
			endFrame,
			startErrorSeconds: startFrame / draft.output.fps - beat.startSeconds,
			endErrorSeconds: endFrame / draft.output.fps - beat.endSeconds,
			durationSeconds: beat.endSeconds - beat.startSeconds,
			ready: !problems.some((i) => i.severity === 'blocker'),
			issues: problems,
			...(context ? { context } : {})
		});
		previous = beat;
	}
	result.ready = result.beats.length > 0 && !result.issues.some((i) => i.severity === 'blocker');
	return result;
}
