// SPDX-License-Identifier: MIT
import {
	BUMPER_MAX_DURATION_SECONDS,
	BUMPER_MIN_DURATION_SECONDS,
	isBumperDurationSeconds
} from '$lib/media/contracts';

export const MIN_STUDIO_DURATION_SECONDS = BUMPER_MIN_DURATION_SECONDS;
export const MAX_STUDIO_DURATION_SECONDS = BUMPER_MAX_DURATION_SECONDS;

export interface ApproximatePromptStage {
	startSeconds: number;
	endSeconds: number;
	direction: string;
}

export interface ApproximatePromptStageParseResult {
	stages: readonly ApproximatePromptStage[];
	unparsedSegments: readonly string[];
}

export interface StudioPromptInput {
	durationSeconds: number;
	subjectAction: string;
	settingStyle: string;
	camera: string;
	audio: string;
	stagePlan: readonly ApproximatePromptStage[];
	unparsedStageSegments?: readonly string[];
	consistencyExclusions: string;
	advancedOverride?: {
		enabled: boolean;
		prompt: string;
	};
}

export type PromptChecklistId =
	| 'subject_action'
	| 'setting_style'
	| 'camera'
	| 'audio'
	| 'stage_plan'
	| 'consistency_exclusions'
	| 'advanced_override';

export type PromptChecklistStatus = 'complete' | 'missing' | 'invalid' | 'bypassed';

export interface PromptChecklistItem {
	id: PromptChecklistId;
	label: string;
	status: PromptChecklistStatus;
	detail: string;
}

export type PromptQualityIssueCode =
	| 'duration_out_of_range'
	| 'advanced_override_empty'
	| 'stage_direction_missing'
	| 'stage_range_invalid'
	| 'stage_range_out_of_bounds'
	| 'stage_ranges_overlap'
	| 'stage_ranges_gap'
	| 'stage_plan_incomplete'
	| 'stage_plan_unparsed';

export interface PromptQualityIssue {
	code: PromptQualityIssueCode;
	message: string;
	stageIndex?: number;
}

export interface PromptQualityAnalysis {
	mode: 'structured' | 'advanced_override';
	ready: boolean;
	completionPercent: number;
	checklist: readonly PromptChecklistItem[];
	issues: readonly PromptQualityIssue[];
}

export interface StudioPromptComposition {
	prompt: string;
	analysis: PromptQualityAnalysis;
}

function normalizeWhitespace(value: string): string {
	return value.trim().replace(/\s+/gu, ' ');
}

export function parseApproximatePromptStagePlan(value: string): ApproximatePromptStageParseResult {
	const stages: ApproximatePromptStage[] = [];
	const unparsedSegments: string[] = [];
	for (const part of value
		.split(/(?:\r?\n|[;·])/gu)
		.map((part) => part.trim())
		.filter(Boolean)) {
		const match = part.match(
			/^(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)\s*s?\s*(?::|—|-)?\s*(.+)$/iu
		);
		if (!match) {
			unparsedSegments.push(part);
			continue;
		}
		stages.push({
			startSeconds: Number(match[1]),
			endSeconds: Number(match[2]),
			direction: match[3].trim()
		});
	}
	return { stages, unparsedSegments };
}

export function parseApproximatePromptStages(value: string): ApproximatePromptStage[] {
	return [...parseApproximatePromptStagePlan(value).stages];
}

function withTerminalPunctuation(value: string): string {
	return /[.!?]$/u.test(value) ? value : `${value}.`;
}

function formatSeconds(value: number): string {
	return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
}

function textChecklistItem(
	id: Exclude<PromptChecklistId, 'stage_plan' | 'advanced_override'>,
	label: string,
	value: string,
	bypassed: boolean
): PromptChecklistItem {
	if (bypassed) {
		return {
			id,
			label,
			status: 'bypassed',
			detail: 'An explicit advanced prompt replaces the structured field.'
		};
	}
	const complete = normalizeWhitespace(value).length > 0;
	return {
		id,
		label,
		status: complete ? 'complete' : 'missing',
		detail: complete
			? 'Included in the exact prompt.'
			: `Optional — add ${label.toLowerCase()} when it matters.`
	};
}

function analyzeStages(
	stages: readonly ApproximatePromptStage[],
	durationSeconds: number,
	bypassed: boolean,
	unparsedSegments: readonly string[]
): { item: PromptChecklistItem; issues: PromptQualityIssue[] } {
	if (bypassed) {
		return {
			item: {
				id: 'stage_plan',
				label: 'Approximate stage plan',
				status: 'bypassed',
				detail: 'The advanced prompt supplies its own direction.'
			},
			issues: []
		};
	}
	if (stages.length === 0 && unparsedSegments.length === 0) {
		return {
			item: {
				id: 'stage_plan',
				label: 'Approximate stage plan',
				status: 'missing',
				detail: 'At least one approximate stage is required.'
			},
			issues: []
		};
	}

	const issues: PromptQualityIssue[] = unparsedSegments.map((segment) => ({
		code: 'stage_plan_unparsed',
		message: `Could not read timing direction “${segment}”. Use “0–8s — visible change”.`
	}));
	let previousEnd = 0;
	for (const [stageIndex, stage] of stages.entries()) {
		if (!normalizeWhitespace(stage.direction)) {
			issues.push({
				code: 'stage_direction_missing',
				message: `Stage ${stageIndex + 1} needs a direction.`,
				stageIndex
			});
		}
		if (
			!Number.isFinite(stage.startSeconds) ||
			!Number.isFinite(stage.endSeconds) ||
			stage.startSeconds < 0 ||
			stage.endSeconds <= stage.startSeconds
		) {
			issues.push({
				code: 'stage_range_invalid',
				message: `Stage ${stageIndex + 1} must have a finite, increasing time range.`,
				stageIndex
			});
		} else {
			if (stage.endSeconds > durationSeconds) {
				issues.push({
					code: 'stage_range_out_of_bounds',
					message: `Stage ${stageIndex + 1} ends after the ${formatSeconds(durationSeconds)} second duration.`,
					stageIndex
				});
			}
			if (stageIndex > 0 && stage.startSeconds < previousEnd) {
				issues.push({
					code: 'stage_ranges_overlap',
					message: `Stage ${stageIndex + 1} overlaps the preceding stage.`,
					stageIndex
				});
			}
			if (stageIndex > 0 && stage.startSeconds > previousEnd) {
				issues.push({
					code: 'stage_ranges_gap',
					message: `Stage ${stageIndex + 1} leaves a gap after the preceding stage.`,
					stageIndex
				});
			}
			previousEnd = stage.endSeconds;
		}
	}
	if (stages.length > 0 && (stages[0]?.startSeconds !== 0 || previousEnd !== durationSeconds)) {
		issues.push({
			code: 'stage_plan_incomplete',
			message: `The stage plan must run continuously from 0 through ${formatSeconds(durationSeconds)} seconds.`
		});
	}

	return {
		item: {
			id: 'stage_plan',
			label: 'Approximate stage plan',
			status: issues.length === 0 ? 'complete' : 'invalid',
			detail:
				issues.length === 0
					? 'Ranges fit the requested duration; timing remains approximate.'
					: 'Correct every timing direction before generation.'
		},
		issues
	};
}

export function analyzeStudioPrompt(input: StudioPromptInput): PromptQualityAnalysis {
	const mode = input.advancedOverride?.enabled ? 'advanced_override' : 'structured';
	const bypassed = mode === 'advanced_override';
	const issues: PromptQualityIssue[] = [];
	if (!isBumperDurationSeconds(input.durationSeconds)) {
		issues.push({
			code: 'duration_out_of_range',
			message: `Duration must be a whole number from ${MIN_STUDIO_DURATION_SECONDS} through ${MAX_STUDIO_DURATION_SECONDS} seconds.`
		});
	}

	const stageAnalysis = analyzeStages(
		input.stagePlan,
		input.durationSeconds,
		bypassed,
		input.unparsedStageSegments ?? []
	);
	issues.push(...stageAnalysis.issues);

	const checklist: PromptChecklistItem[] = [
		textChecklistItem('subject_action', 'Subject and action', input.subjectAction, bypassed),
		textChecklistItem('setting_style', 'Setting and style', input.settingStyle, bypassed),
		textChecklistItem('camera', 'Camera direction', input.camera, bypassed),
		textChecklistItem('audio', 'Audio direction', input.audio, bypassed),
		stageAnalysis.item,
		textChecklistItem(
			'consistency_exclusions',
			'Consistency and exclusions',
			input.consistencyExclusions,
			bypassed
		)
	];

	if (bypassed) {
		const overrideComplete = normalizeWhitespace(input.advancedOverride?.prompt ?? '').length > 0;
		checklist.push({
			id: 'advanced_override',
			label: 'Advanced prompt override',
			status: overrideComplete ? 'complete' : 'missing',
			detail: overrideComplete
				? 'The normalized override is the exact prompt.'
				: 'Enter an advanced prompt or disable the override.'
		});
		if (!overrideComplete) {
			issues.push({
				code: 'advanced_override_empty',
				message: 'The enabled advanced prompt override cannot be empty.'
			});
		}
	}

	const applicable = checklist.filter((item) => item.status !== 'bypassed');
	const complete = applicable.filter((item) => item.status === 'complete').length;
	const completionPercent =
		applicable.length === 0 ? 0 : Math.round((complete / applicable.length) * 100);
	const subjectReady =
		checklist.find((item) => item.id === 'subject_action')?.status === 'complete';
	const stageReady = checklist.find((item) => item.id === 'stage_plan')?.status === 'complete';
	const overrideReady = checklist.find((item) => item.id === 'advanced_override')?.status;
	const ready =
		issues.length === 0 &&
		(mode === 'advanced_override'
			? overrideReady === 'complete'
			: subjectReady && (input.durationSeconds <= 12 || stageReady));

	return { mode, ready, completionPercent, checklist, issues };
}

function composeStructuredPrompt(input: StudioPromptInput): string {
	const stages = input.stagePlan
		.map(
			(stage) =>
				`${formatSeconds(stage.startSeconds)}–${formatSeconds(stage.endSeconds)}s — ${normalizeWhitespace(stage.direction)}`
		)
		.join('; ');
	const sections = [
		['Subject and action', input.subjectAction],
		['Setting and style', input.settingStyle],
		['Camera', input.camera],
		['Audio', input.audio]
	]
		.filter(([, value]) => normalizeWhitespace(value).length > 0)
		.map(([label, value]) => `${label}: ${withTerminalPunctuation(normalizeWhitespace(value))}`);
	if (stages) {
		sections.push(
			`Approximate stage plan (directional timing, not frame-accurate): ${withTerminalPunctuation(stages)}`
		);
	}
	const exclusions = normalizeWhitespace(input.consistencyExclusions);
	if (exclusions) {
		sections.push(`Consistency and exclusions: ${withTerminalPunctuation(exclusions)}`);
	}
	return sections.join('\n\n');
}

export function composeStudioPrompt(input: StudioPromptInput): StudioPromptComposition {
	const analysis = analyzeStudioPrompt(input);
	const prompt = input.advancedOverride?.enabled
		? normalizeWhitespace(input.advancedOverride.prompt)
		: composeStructuredPrompt(input);
	return { prompt, analysis };
}
