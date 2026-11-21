// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { compileDjMixBranding, type DjMixBrandingPlan } from './branding.ts';
import {
	computeDjMixSplitSheet,
	DjMixSplitSheetError,
	type DjMixSplitSheet,
	type DjMixSplitSheetOptions
} from './split-sheet.ts';
import { DJ_MIX_SPLIT_SHEET_SCHEMA, djMixDuration, type DjMixDraft } from './contracts.ts';
import { productionDuration } from './production.ts';

export const DJ_MIX_TRACKLIST_SCHEMA = 'aimvs-dj-mix-tracklist/v1';
export const DJ_MIX_DELIVERABLES_SCHEMA = 'aimvs-dj-mix-deliverables/v1';

export interface DjMixTracklistFile {
	schema: typeof DJ_MIX_TRACKLIST_SCHEMA;
	title: string;
	artist: string;
	durationSeconds: number;
	clock?: { recordingZeroProgramSeconds: number; programDurationSeconds: number };
	tracks: Array<{
		index: number;
		startSeconds: number;
		endSeconds: number;
		programStartSeconds?: number;
		programEndSeconds?: number;
		artist: string;
		title: string;
		label: string;
		bpm?: number;
		key?: string;
		isrc?: string;
		splits: DjMixDraft['tracks'][number]['splits'];
	}>;
}

export interface DjMixDeliverableBundle {
	schema: typeof DJ_MIX_DELIVERABLES_SCHEMA;
	title: string;
	artist: string;
	durationSeconds: number;
	splitSheet: DjMixSplitSheet & { status: 'declared' | 'unresolved' };
	branding: DjMixBrandingPlan;
	tracklist: DjMixTracklistFile;
	youtubeDescription: string;
}

export interface CompileDjMixDeliverablesOptions extends DjMixSplitSheetOptions {
	mixId?: string;
}

export function formatDjMixTimestamp(seconds: number): string {
	const total = Math.max(0, Math.floor(seconds));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const secs = total % 60;
	if (hours > 0) {
		return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
	}
	return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function compileTracklist(draft: DjMixDraft): DjMixTracklistFile {
	return {
		schema: DJ_MIX_TRACKLIST_SCHEMA,
		title: draft.title,
		artist: draft.artist,
		durationSeconds: djMixDuration(draft),
		...(draft.production
			? {
					clock: {
						recordingZeroProgramSeconds: draft.production.program.prerollSeconds,
						programDurationSeconds: productionDuration(draft.production, djMixDuration(draft))
					}
				}
			: {}),
		tracks: draft.tracks.map((track) => ({
			index: track.index,
			startSeconds: track.startSeconds,
			endSeconds: track.endSeconds,
			...(draft.production
				? {
						programStartSeconds: track.startSeconds + draft.production.program.prerollSeconds,
						programEndSeconds: track.endSeconds + draft.production.program.prerollSeconds
					}
				: {}),
			artist: track.artist,
			title: track.title,
			label: track.label,
			...(track.bpm === undefined ? {} : { bpm: track.bpm }),
			...(track.key === undefined ? {} : { key: track.key }),
			...(track.isrc === undefined ? {} : { isrc: track.isrc }),
			splits: track.splits
		}))
	};
}

export function compileDjMixYoutubeDescription(
	draft: DjMixDraft,
	branding: DjMixBrandingPlan,
	splitSheet: DjMixSplitSheet
): string {
	const lines: string[] = [`${draft.artist} — ${draft.title}`];
	if (branding.metadata.label || branding.metadata.catalogNumber) {
		lines.push(
			[branding.metadata.label, branding.metadata.catalogNumber].filter(Boolean).join(' · ')
		);
	}
	if (draft.genre) lines.push(draft.genre);
	if (draft.recordedAt) lines.push(draft.recordedAt);
	lines.push('');
	lines.push('Tracklist:');
	for (const track of draft.tracks) {
		lines.push(
			`${formatDjMixTimestamp(track.startSeconds + (draft.production?.program.prerollSeconds ?? 0))} ${track.artist} — ${track.title}${
				track.label ? ` [${track.label}]` : ''
			}`
		);
	}
	if (branding.credits.length > 0) {
		lines.push('');
		lines.push('Credits:');
		lines.push(...branding.credits);
	}
	if (splitSheet.showrunnerFeePercent > 0) {
		lines.push('');
		lines.push(
			`Includes a ${splitSheet.showrunnerFeePercent}% showrunner/curation share; the remaining shares are the creators' declared splits.`
		);
	}
	if (branding.metadata.explicit) {
		lines.push('');
		lines.push('Explicit content.');
	}
	return `${lines.join('\n')}\n`;
}

export function compileDjMixDeliverables(
	draft: DjMixDraft,
	options: CompileDjMixDeliverablesOptions = {}
): DjMixDeliverableBundle {
	let splitSheet: DjMixDeliverableBundle['splitSheet'];
	try {
		splitSheet = {
			...computeDjMixSplitSheet(draft, {
				...(options.showrunnerFeePercent === undefined
					? {}
					: { showrunnerFeePercent: options.showrunnerFeePercent })
			}),
			status: 'declared'
		};
	} catch (error) {
		if (
			!(error instanceof DjMixSplitSheetError) ||
			![
				'dj_mix_split_missing',
				'dj_mix_split_share_invalid',
				'dj_mix_split_total_unbalanced'
			].includes(error.code)
		)
			throw error;
		splitSheet = {
			schema: DJ_MIX_SPLIT_SHEET_SCHEMA,
			title: draft.title,
			artist: draft.artist,
			durationSeconds: djMixDuration(draft),
			showrunnerFeePercent: 0,
			entries: [],
			totalPercent: 0,
			balanced: false,
			status: 'unresolved',
			warnings: [
				`Creative export only: royalty splits unresolved (${error.code}); no allocations or showrunner fee computed.`
			]
		};
	}
	const branding = compileDjMixBranding(draft);
	return {
		schema: DJ_MIX_DELIVERABLES_SCHEMA,
		title: draft.title,
		artist: draft.artist,
		durationSeconds: productionDuration(draft.production, djMixDuration(draft)),
		splitSheet,
		branding,
		tracklist: compileTracklist(draft),
		youtubeDescription: compileDjMixYoutubeDescription(draft, branding, splitSheet)
	};
}

export function writeDjMixDeliverableSidecars(
	bundle: DjMixDeliverableBundle,
	outputDir: string
): Record<string, string> {
	mkdirSync(outputDir, { recursive: true });
	const files: Record<string, string> = {
		'split-sheet.json': join(outputDir, 'split-sheet.json'),
		'branding.json': join(outputDir, 'branding.json'),
		'tracklist.json': join(outputDir, 'tracklist.json'),
		'youtube-description.txt': join(outputDir, 'youtube-description.txt')
	};
	writeFileSync(files['split-sheet.json'], `${JSON.stringify(bundle.splitSheet, null, 2)}\n`);
	writeFileSync(files['branding.json'], `${JSON.stringify(bundle.branding, null, 2)}\n`);
	writeFileSync(files['tracklist.json'], `${JSON.stringify(bundle.tracklist, null, 2)}\n`);
	writeFileSync(files['youtube-description.txt'], bundle.youtubeDescription);
	return files;
}
