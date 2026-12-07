// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { DJ_MIX_BRANDING_SCHEMA, type DjMixDraft, type DjMixTrack } from './contracts.ts';

type LowerThirdStyle = 'clean' | 'panel' | 'edge';

export interface DjMixBrandingPlan {
	schema: 'aimvs-dj-mix-branding/v1';
	fileStem: string;
	watermark: {
		text: string;
		position: 'top-right';
		primaryColor: string;
		accentColor: string;
	} | null;
	lowerThird: {
		style: LowerThirdStyle;
		anchor: 'bottom-left';
		primaryColor: string;
		accentColor: string;
	};
	trackCards: Array<{
		trackIndex: number;
		startSeconds: number;
		endSeconds: number;
		lines: string[];
		primaryColor: string;
		accentColor: string;
		style: LowerThirdStyle;
	}>;
	credits: string[];
	metadata: {
		title: string;
		artist: string;
		album: string;
		genre: string;
		comment: string;
		label: string;
		catalogNumber: string;
		explicit: boolean;
		recordedAt?: string;
	};
}

const MAX_TRACK_CREDITS = 200;
const MAX_FILE_STEM_LENGTH = 80;

function joinNonEmpty(values: string[], separator: string): string {
	return values
		.map((value) => value.trim())
		.filter((value) => value.length > 0)
		.join(separator);
}

function slugify(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

export function brandingLinesForTrack(track: DjMixTrack): string[] {
	const lines: string[] = [];
	const artist = track.artist.trim();
	const title = track.title.trim();
	if (artist) lines.push(artist);
	if (title) lines.push(title);

	const detail: string[] = [];
	const label = track.label.trim();
	if (label) detail.push(label);
	if (track.bpm !== undefined) detail.push(String(track.bpm));
	const key = track.key?.trim();
	if (key) detail.push(key);
	if (detail.length > 0) lines.push(detail.join(' · '));

	return lines;
}

export function compileDjMixBranding(draft: DjMixDraft): DjMixBrandingPlan {
	const { branding } = draft;
	const primaryColor = branding.primaryColor;
	const accentColor = branding.accentColor;

	const label = branding.labelName.trim();
	const catalogNumber = branding.catalogNumber.trim();
	const labelCatalogLine = joinNonEmpty([label, catalogNumber], ' · ');

	const stationLine = joinNonEmpty([branding.stationName, branding.stationTagline], ' — ');
	const watermarkText = joinNonEmpty([branding.stationName, branding.stationTagline], ' · ');

	const fileStemSource = `${draft.artist} - ${draft.title}${
		catalogNumber ? ` ${catalogNumber}` : ''
	}`;
	const fileStem =
		slugify(fileStemSource).slice(0, MAX_FILE_STEM_LENGTH).replace(/-+$/g, '') || 'dj-mix';

	const credits: string[] = [];
	const seenCredits = new Set<string>();
	const addCredit = (line: string) => {
		const value = line.trim();
		if (value.length === 0 || seenCredits.has(value)) return;
		seenCredits.add(value);
		credits.push(value);
	};

	for (const line of branding.creditsLine.split(/\r?\n/)) addCredit(line);
	if (labelCatalogLine) addCredit(labelCatalogLine);
	for (const track of draft.tracks.slice(0, MAX_TRACK_CREDITS)) {
		const artist = track.artist.trim();
		const title = track.title.trim();
		if (artist && title) addCredit(`${artist} — ${title}`);
	}

	const commentLines: string[] = [];
	if (labelCatalogLine) commentLines.push(labelCatalogLine);
	if (stationLine) commentLines.push(stationLine);
	if (branding.creditsLine.trim()) commentLines.push(branding.creditsLine.trim());
	if (branding.explicit) commentLines.push('Explicit');
	commentLines.push('Tracklist:');
	for (const track of draft.tracks) {
		commentLines.push(
			`${String(track.index).padStart(2, '0')}. ${track.artist.trim()} — ${track.title.trim()}`
		);
	}

	const metadata: DjMixBrandingPlan['metadata'] = {
		title: draft.title,
		artist: draft.artist,
		album: label || 'DJ Mix',
		genre: draft.genre,
		comment: commentLines.join('\n'),
		label: branding.labelName,
		catalogNumber: branding.catalogNumber,
		explicit: branding.explicit,
		...(draft.recordedAt !== undefined ? { recordedAt: draft.recordedAt } : {})
	};

	return {
		schema: DJ_MIX_BRANDING_SCHEMA,
		fileStem,
		watermark: branding.watermark
			? {
					text: watermarkText,
					position: 'top-right',
					primaryColor,
					accentColor
				}
			: null,
		lowerThird: {
			style: branding.lowerThirdStyle,
			anchor: 'bottom-left',
			primaryColor,
			accentColor
		},
		trackCards: draft.tracks.map((track) => ({
			trackIndex: track.index,
			startSeconds: track.startSeconds,
			endSeconds: track.endSeconds,
			lines: brandingLinesForTrack(track),
			primaryColor,
			accentColor,
			style: branding.lowerThirdStyle
		})),
		credits,
		metadata
	};
}
