// SPDX-License-Identifier: MIT

import { normalizeBrandingContentTags, type BrandingContentTag } from './branding-reviews';

export const BUMPER_DURATION_THRESHOLD_SECONDS = 30;

export interface ContentClassificationInput {
	title?: string | null;
	fileName?: string | null;
	sourceHost?: string | null;
	sourcePath?: string | null;
	durationSeconds?: number | null;
	genre?: string | null;
	description?: string | null;
	keywords?: readonly string[] | string | null;
	existingTemplate?: string | null;
	existingContentTags?: readonly BrandingContentTag[] | null;
	defaultPreset?: 'collection-standard' | 'music-video' | 'soundroom-standard';
}

export interface ContentClassificationResult {
	template:
		'bumper' | 'short-episodic' | 'collection-standard' | 'music-video' | 'soundroom-standard';
	contentTags: BrandingContentTag[];
	reason:
		| 'duration_bumper'
		| 'existing_tags'
		| 'existing_template'
		| 'soundroom_source'
		| 'genre_match'
		| 'episodic_signal'
		| 'short_film_signal'
		| 'default';
}

const NARRATIVE_SHORT_GENRE_RE =
	/^(?:short_film|short[-_\s]?film|film|movie|narrative|animation|documentary|interview|spoken_word)$/iu;
const EPISODIC_GENRE_RE =
	/^(?:episodic|episodic_short|episodic[-_\s]?short|series|episode|web[-_\s]?series)$/iu;

const EPISODIC_SIGNAL_RE =
	/\b(?:episode\s*(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|[ivx]{1,4})|ep\.?\s*\d+|s\d{1,2}e\d{1,2}|chapter\s*(?:\d+|one|two|three|four|five)|part\s*(?:\d+|one|two|three|four|five)|episodic(?:\s+short|\s+series)?)\b/iu;

const SHORT_FILM_SIGNAL_RE =
	/\b(?:short\s+film|narrative\s+short|animated\s+short|ai\s+short\s+film|micro[- ]?film)\b/iu;

function normalizeKeywordsText(keywords: readonly string[] | string | null | undefined): string {
	if (!keywords) return '';
	if (Array.isArray(keywords)) {
		return keywords.filter((k): k is string => typeof k === 'string').join(' ');
	}
	if (typeof keywords === 'string') {
		const trimmed = keywords.trim();
		if (trimmed.startsWith('[')) {
			try {
				const parsed = JSON.parse(trimmed);
				if (Array.isArray(parsed)) {
					return parsed.filter((k): k is string => typeof k === 'string').join(' ');
				}
			} catch {
				// Fall through to raw string
			}
		}
		return trimmed;
	}
	return '';
}

function mergeTags(
	existing: readonly BrandingContentTag[] | null | undefined,
	...additions: BrandingContentTag[]
): BrandingContentTag[] {
	return normalizeBrandingContentTags([...(existing ?? []), ...additions]);
}

/**
 * Deterministically classify an intake video's finishing template and narrative
 * content tags (`short_film` / `episodic_short`) from duration, Showrunner
 * metadata, and title/filename signals.
 */
export function classifyContentTemplateAndTags(
	input: ContentClassificationInput
): ContentClassificationResult {
	const existingTags = normalizeBrandingContentTags(input.existingContentTags ?? []);
	const existingTemplate = input.existingTemplate?.trim() || '';
	const defaultTemplate = input.defaultPreset ?? 'collection-standard';

	// 0. The SoundRoom source routing (`upload.thesoundroom.link` / `thesoundroom.link` / explicit preset):
	// always uses The SoundRoom profile (top-right cream logo; red underline lower-third <=6m; logo-only >6m).
	const isSoundRoomHost =
		Boolean(input.sourceHost && /(?:^|\.)thesoundroom\.link$/iu.test(input.sourceHost.trim())) ||
		Boolean(
			input.sourcePath &&
			/(?:^|[\\/])(?:upload\.)?thesoundroom\.link(?:[\\/]|$)/iu.test(input.sourcePath)
		);
	if (existingTemplate === 'soundroom-standard' || isSoundRoomHost) {
		return {
			template: 'soundroom-standard',
			contentTags: existingTags,
			reason: existingTemplate === 'soundroom-standard' ? 'existing_template' : 'soundroom_source'
		};
	}

	// 1. Clips 30s or less (or explicitly tagged/templated as bumper) are always handle-only bumpers.
	if (
		typeof input.durationSeconds === 'number' &&
		Number.isFinite(input.durationSeconds) &&
		input.durationSeconds > 0 &&
		input.durationSeconds <= BUMPER_DURATION_THRESHOLD_SECONDS
	) {
		return {
			template: 'bumper',
			contentTags: mergeTags(existingTags, 'bumper'),
			reason: 'duration_bumper'
		};
	}

	if (existingTags.includes('bumper') || existingTemplate === 'bumper') {
		return {
			template: 'bumper',
			contentTags: mergeTags(existingTags, 'bumper'),
			reason: existingTags.includes('bumper') ? 'existing_tags' : 'existing_template'
		};
	}

	// 2. Preserve explicit narrative tags unless pinned to legacy music-video.
	const hasNarrativeTag =
		existingTags.includes('short_film') || existingTags.includes('episodic_short');
	if (hasNarrativeTag) {
		return {
			template: existingTemplate === 'music-video' ? 'music-video' : 'short-episodic',
			contentTags: existingTags,
			reason: 'existing_tags'
		};
	}

	// 3. Respect explicit short-episodic template selection.
	if (existingTemplate === 'short-episodic') {
		const haystack = `${input.title ?? ''} ${input.fileName ?? ''} ${input.description ?? ''} ${normalizeKeywordsText(input.keywords)}`;
		const inferredTag: BrandingContentTag = EPISODIC_SIGNAL_RE.test(haystack)
			? 'episodic_short'
			: 'short_film';
		return {
			template: 'short-episodic',
			contentTags: mergeTags(existingTags, inferredTag),
			reason: 'existing_template'
		};
	}

	// 4. Genre-based classification from Showrunner / sidecar metadata.
	const genre = (input.genre ?? '').trim();
	if (genre) {
		if (EPISODIC_GENRE_RE.test(genre)) {
			return {
				template: 'short-episodic',
				contentTags: mergeTags(existingTags, 'episodic_short'),
				reason: 'genre_match'
			};
		}
		if (NARRATIVE_SHORT_GENRE_RE.test(genre)) {
			return {
				template: 'short-episodic',
				contentTags: mergeTags(existingTags, 'short_film'),
				reason: 'genre_match'
			};
		}
	}

	// 5. Title, filename, keyword, and description signals for episodic series or short films.
	const titleAndFile = `${input.title ?? ''} ${input.fileName ?? ''}`;
	const kwText = normalizeKeywordsText(input.keywords);
	const fullHaystack = `${titleAndFile} ${kwText} ${input.description ?? ''}`;

	if (EPISODIC_SIGNAL_RE.test(fullHaystack)) {
		return {
			template: 'short-episodic',
			contentTags: mergeTags(existingTags, 'episodic_short'),
			reason: 'episodic_signal'
		};
	}

	if (SHORT_FILM_SIGNAL_RE.test(fullHaystack)) {
		return {
			template: 'short-episodic',
			contentTags: mergeTags(existingTags, 'short_film'),
			reason: 'short_film_signal'
		};
	}

	return {
		template: existingTemplate === 'music-video' ? 'music-video' : defaultTemplate,
		contentTags: existingTags,
		reason: 'default'
	};
}
