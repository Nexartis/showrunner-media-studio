// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
	analyzeStudioPrompt,
	composeStudioPrompt,
	parseApproximatePromptStagePlan,
	type StudioPromptInput
} from '$lib/components/studio/prompt-composer';

function structuredInput(extra: Partial<StudioPromptInput> = {}): StudioPromptInput {
	return {
		durationSeconds: 8,
		subjectAction: '  A violet signal\nresolves into the approved channel ident  ',
		settingStyle: 'Deep black broadcast space   with premium graphic clarity',
		camera: 'Slow push forward, then hold on the final mark',
		audio: 'A clean kick triggers the resolve; preserve a controlled final ring-out',
		stagePlan: [
			{ startSeconds: 0, endSeconds: 2, direction: 'Signal wakes and gathers energy' },
			{ startSeconds: 2, endSeconds: 6, direction: 'Rhythmic build and visual resolve' },
			{ startSeconds: 6, endSeconds: 8, direction: 'Clean channel-ident hold' }
		],
		consistencyExclusions:
			'Keep the violet palette and ident geometry stable; no people, faces, extra logos, or rapid flashing',
		...extra
	};
}

describe('Studio prompt composer', () => {
	it('deterministically compiles every structured direction into the exact prompt', () => {
		const result = composeStudioPrompt(structuredInput());

		expect(result.prompt).toBe(
			[
				'Subject and action: A violet signal resolves into the approved channel ident.',
				'Setting and style: Deep black broadcast space with premium graphic clarity.',
				'Camera: Slow push forward, then hold on the final mark.',
				'Audio: A clean kick triggers the resolve; preserve a controlled final ring-out.',
				'Approximate stage plan (directional timing, not frame-accurate): 0–2s — Signal wakes and gathers energy; 2–6s — Rhythmic build and visual resolve; 6–8s — Clean channel-ident hold.',
				'Consistency and exclusions: Keep the violet palette and ident geometry stable; no people, faces, extra logos, or rapid flashing.'
			].join('\n\n')
		);
		expect(result.analysis).toMatchObject({
			mode: 'structured',
			ready: true,
			completionPercent: 100,
			issues: []
		});
		expect(result.prompt).not.toMatch(/reference[_ -]?\d|@reference|<reference>/iu);
	});

	it('keeps optional direction visible without blocking a concise ready prompt', () => {
		const analysis = analyzeStudioPrompt(
			structuredInput({ camera: ' \n ', audio: '', consistencyExclusions: '' })
		);

		expect(analysis.ready).toBe(true);
		expect(analysis.completionPercent).toBe(50);
		expect(
			analysis.checklist.filter((item) => item.status === 'missing').map((item) => item.id)
		).toEqual(['camera', 'audio', 'consistency_exclusions']);
	});

	it('uses an explicit normalized advanced override without adding structure or references', () => {
		const result = composeStudioPrompt(
			structuredInput({
				stagePlan: [],
				advancedOverride: {
					enabled: true,
					prompt: '  One continuous shot.\n\n Preserve the supplied geometry exactly.  '
				}
			})
		);

		expect(result.prompt).toBe('One continuous shot. Preserve the supplied geometry exactly.');
		expect(result.analysis).toMatchObject({
			mode: 'advanced_override',
			ready: true,
			completionPercent: 100
		});
		expect(result.analysis.checklist.slice(0, 6).every((item) => item.status === 'bypassed')).toBe(
			true
		);
		expect(result.prompt).not.toContain('@');
	});

	it('fails readiness for an empty enabled override', () => {
		const result = composeStudioPrompt(
			structuredInput({ advancedOverride: { enabled: true, prompt: '  ' } })
		);

		expect(result.prompt).toBe('');
		expect(result.analysis.ready).toBe(false);
		expect(result.analysis.issues).toContainEqual(
			expect.objectContaining({ code: 'advanced_override_empty' })
		);
	});

	it('accepts the 8 and 30 second boundaries without claiming frame accuracy', () => {
		for (const durationSeconds of [8, 30]) {
			const result = composeStudioPrompt(
				structuredInput({
					durationSeconds,
					stagePlan: [
						{ startSeconds: 0, endSeconds: durationSeconds, direction: 'Single evolving shot' }
					]
				})
			);
			expect(result.analysis.ready).toBe(true);
			expect(result.prompt).toContain('directional timing, not frame-accurate');
		}
	});

	it('rejects durations and timeline ranges outside the caller-provided boundary', () => {
		const tooShort = analyzeStudioPrompt(structuredInput({ durationSeconds: 7 }));
		const tooLong = analyzeStudioPrompt(structuredInput({ durationSeconds: 31 }));
		const outOfBounds = analyzeStudioPrompt(
			structuredInput({
				durationSeconds: 12,
				stagePlan: [{ startSeconds: 8, endSeconds: 13, direction: 'Late hold' }]
			})
		);
		const overlap = analyzeStudioPrompt(
			structuredInput({
				stagePlan: [
					{ startSeconds: 0, endSeconds: 5, direction: 'Build' },
					{ startSeconds: 4.5, endSeconds: 8, direction: 'Resolve' }
				]
			})
		);

		expect(tooShort.issues.map((issue) => issue.code)).toContain('duration_out_of_range');
		expect(tooLong.issues.map((issue) => issue.code)).toContain('duration_out_of_range');
		expect(outOfBounds.issues).toContainEqual(
			expect.objectContaining({ code: 'stage_range_out_of_bounds', stageIndex: 0 })
		);
		expect(overlap.issues).toContainEqual(
			expect.objectContaining({ code: 'stage_ranges_overlap', stageIndex: 1 })
		);
		expect(outOfBounds.ready).toBe(false);
		expect(overlap.ready).toBe(false);
	});

	it('blocks and reports a wholly unparseable timing direction even for a short bumper', () => {
		const parsed = parseApproximatePromptStagePlan('first the signal appears');
		const analysis = analyzeStudioPrompt(
			structuredInput({
				durationSeconds: 8,
				stagePlan: parsed.stages,
				unparsedStageSegments: parsed.unparsedSegments
			})
		);

		expect(parsed).toEqual({ stages: [], unparsedSegments: ['first the signal appears'] });
		expect(analysis.ready).toBe(false);
		expect(analysis.checklist.find((item) => item.id === 'stage_plan')?.status).toBe('invalid');
		expect(analysis.issues).toContainEqual(
			expect.objectContaining({
				code: 'stage_plan_unparsed',
				message: expect.stringContaining('first the signal appears')
			})
		);
	});

	it('preserves every rejected segment while validating the parsed stages around it', () => {
		const parsed = parseApproximatePromptStagePlan(
			'0–4s — signal builds · then make it magical · 4–8s — ident holds'
		);
		const analysis = analyzeStudioPrompt(
			structuredInput({
				stagePlan: parsed.stages,
				unparsedStageSegments: parsed.unparsedSegments
			})
		);

		expect(parsed.stages).toHaveLength(2);
		expect(parsed.unparsedSegments).toEqual(['then make it magical']);
		expect(analysis.ready).toBe(false);
		expect(analysis.issues.map((issue) => issue.code)).toEqual(['stage_plan_unparsed']);
	});
});
