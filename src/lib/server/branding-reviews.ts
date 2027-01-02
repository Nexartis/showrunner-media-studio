// SPDX-License-Identifier: MIT
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { applySqlitePragmas } from './sqlite-pragmas';

import { RESEARCH_VALIDATION_STATUSES } from './research-validation';

export const BRANDING_RESEARCH_STATUSES = ['pending', ...RESEARCH_VALIDATION_STATUSES] as const;
export type BrandingResearchStatus = (typeof BRANDING_RESEARCH_STATUSES)[number];

export const BRANDING_DECISIONS = ['pending', 'approved', 'needs_correction', 'held'] as const;
export type BrandingDecision = (typeof BRANDING_DECISIONS)[number];

export const BRANDING_CONTENT_TAGS = [
	'bumper',
	'short_film',
	'episodic_short',
	'drug_use',
	'explicit_language',
	'suggestive_nudity',
	'sexually_explicit',
	'violence'
] as const;
export type BrandingContentTag = (typeof BRANDING_CONTENT_TAGS)[number];

export const BRANDING_CONTENT_TAG_LABELS: Record<BrandingContentTag, string> = {
	bumper: 'Bumper',
	short_film: 'Short Film',
	episodic_short: 'Episodic Short',
	drug_use: 'Drug Use',
	explicit_language: 'Explicit Language',
	suggestive_nudity: 'Suggestive / Partial Nudity',
	sexually_explicit: 'Sexually Explicit',
	violence: 'Violence'
};

export const BRANDING_ADVISORY_TAGS: readonly BrandingContentTag[] = [
	'drug_use',
	'explicit_language',
	'suggestive_nudity',
	'sexually_explicit',
	'violence'
];

export function expandBrandingContentTagAliases(tags: readonly string[]): string[] {
	const out: string[] = [];
	for (const t of tags) {
		out.push(t);
		if (t === 'bumper') out.push('station bumper');
		else if (t === 'short_film') out.push('short film');
		else if (t === 'episodic_short') out.push('episodic short', 'episodic');
		else if (t === 'drug_use') out.push('drug use', 'advisory:drug_use');
		else if (t === 'explicit_language') out.push('explicit language', 'bad language', 'advisory:explicit_language');
		else if (t === 'suggestive_nudity') out.push('partial nudity', 'nudity', 'advisory:suggestive_nudity');
		else if (t === 'sexually_explicit') out.push('sexually explicit', 'advisory:sexually_explicit');
		else if (t === 'violence') out.push('violent content', 'graphic violence', 'advisory:violence');
	}
	return [...new Set(out)];
}

export const BRANDING_CONTEXT_FLAGS = [
	'explicit_title_review',
	'duration_over_10m',
	'duration_under_30s',
	'missing_audio_stream',
	'below_720p',
	'vertical_aspect',
	'probe_error'
] as const;
export type BrandingContextFlag = (typeof BRANDING_CONTEXT_FLAGS)[number];

const CONTENT_TAG_SET = new Set<string>(BRANDING_CONTENT_TAGS);
const CONTEXT_FLAG_SET = new Set<string>(BRANDING_CONTEXT_FLAGS);

export function normalizeBrandingContextFlags(
	raw: readonly unknown[] | undefined | null
): BrandingContextFlag[] {
	if (!Array.isArray(raw)) return [];
	const out: BrandingContextFlag[] = [];
	for (const entry of raw) {
		const value = String(entry ?? '')
			.trim()
			.toLowerCase();
		if (CONTEXT_FLAG_SET.has(value) && !out.includes(value as BrandingContextFlag)) {
			out.push(value as BrandingContextFlag);
		}
	}
	return out;
}

export function parseBrandingContextFlags(rawJson: unknown): BrandingContextFlag[] {
	if (typeof rawJson !== 'string' || !rawJson.trim()) return [];
	try {
		const parsed = JSON.parse(rawJson);
		return Array.isArray(parsed) ? normalizeBrandingContextFlags(parsed) : [];
	} catch {
		return [];
	}
}

export function normalizeBrandingContentTags(
	raw: readonly unknown[] | undefined | null
): BrandingContentTag[] {
	if (!Array.isArray(raw)) return [];
	const out: BrandingContentTag[] = [];
	for (const entry of raw) {
		const value = String(entry ?? '')
			.trim()
			.toLowerCase();
		if (CONTENT_TAG_SET.has(value) && !out.includes(value as BrandingContentTag)) {
			out.push(value as BrandingContentTag);
		}
	}
	return out;
}

export function parseBrandingContentTags(rawJson: unknown): BrandingContentTag[] {
	if (typeof rawJson !== 'string' || !rawJson.trim()) return [];
	try {
		const parsed = JSON.parse(rawJson);
		return Array.isArray(parsed) ? normalizeBrandingContentTags(parsed) : [];
	} catch {
		return [];
	}
}

export interface BrandingReviewRecord {
	approvedRender?: string | null;
	sourceSha256: string;
	sourcePath: string;
	title: string;
	artist: string;
	handle: string;
	platform: string;
	template: string;
	decision: BrandingDecision;
	note: string;
	reviewerName: string;
	researchStatus: BrandingResearchStatus;
	research: Record<string, unknown>;
	isPremiere: boolean;
	contentTags: BrandingContentTag[];
	dismissedFlags: BrandingContextFlag[];
	updatedAt: string;
}

export interface BrandingReviewInput {
	sourceSha256: string;
	sourcePath: string;
	title: string;
	artist: string;
	handle?: string;
	platform?: string;
	template?: string;
	decision?: BrandingDecision;
	note?: string;
	reviewerName?: string;
	researchStatus?: BrandingResearchStatus;
	research?: unknown;
	isPremiere?: boolean;
	contentTags?: readonly string[];
	dismissedFlags?: readonly string[];
}

const SINGLE_BRANDING_HANDLE = '@[A-Za-z0-9_.-]{1,40}';
const BRANDING_PLATFORM_PREFIX = '(?:X|IG|YT|TikTok|Suno|Udio|YouTube|Instagram|Spotify|FB):\\s*';
const BRANDING_HANDLE_SEPARATOR = '(?:\\s*(?:,|·|•|\\||\\/|&|\\+|;|\\r?\\n)\\s*|\\s+)';

export const BRANDING_HANDLE_RE = new RegExp(
	`^${BRANDING_PLATFORM_PREFIX}${SINGLE_BRANDING_HANDLE}(?:${BRANDING_HANDLE_SEPARATOR}(?:${BRANDING_PLATFORM_PREFIX})?${SINGLE_BRANDING_HANDLE})*$`,
	'u'
);

export const BRANDING_HANDLE_ERROR_MESSAGE =
	'Use X: @handle (or multiple attributions like X: @handle1 · YT: @handle2) or leave blank for review';

export function isValidBrandingHandle(value: string | undefined | null): boolean {
	const trimmed = String(value ?? '').trim();
	if (!trimmed) return true;
	if (trimmed.length > 240) return false;
	return BRANDING_HANDLE_RE.test(trimmed);
}

export class BrandingReviewError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 422
	) {
		super(message);
		this.name = 'BrandingReviewError';
	}
}

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS branding_reviews (
  source_sha256 TEXT PRIMARY KEY,
  source_path TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  handle TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'X',
  template TEXT NOT NULL DEFAULT 'collection-standard',
  decision TEXT NOT NULL DEFAULT 'pending',
  approved_render TEXT,
  note TEXT NOT NULL DEFAULT '',
  reviewer_name TEXT NOT NULL DEFAULT '',
  research_status TEXT NOT NULL DEFAULT 'pending',
  research_json TEXT NOT NULL DEFAULT '{}',
  is_premiere INTEGER NOT NULL DEFAULT 0,
  content_tags_json TEXT NOT NULL DEFAULT '[]',
  dismissed_flags_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
) STRICT;
`;

function assertRecord(input: BrandingReviewInput): void {
	if (!/^[a-f0-9]{64}$/.test(input.sourceSha256)) {
		throw new BrandingReviewError('branding_source_sha_invalid', 'sourceSha256 must be 64 hex characters');
	}
	if (!input.sourcePath.trim()) {
		throw new BrandingReviewError('branding_source_path_required', 'sourcePath is required');
	}
	if (!input.title.trim()) {
		throw new BrandingReviewError('branding_title_required', 'A label title is required');
	}
	if (!input.artist.trim()) {
		throw new BrandingReviewError('branding_artist_required', 'A label artist is required');
	}
	if (input.decision && !BRANDING_DECISIONS.includes(input.decision)) {
		throw new BrandingReviewError('branding_decision_invalid', 'Unknown branding decision');
	}
	if (input.researchStatus && !BRANDING_RESEARCH_STATUSES.includes(input.researchStatus)) {
		throw new BrandingReviewError('branding_research_status_invalid', 'Unknown research status');
	}
	if (input.handle && !isValidBrandingHandle(input.handle)) {
		throw new BrandingReviewError('branding_handle_invalid', BRANDING_HANDLE_ERROR_MESSAGE);
	}
	if (input.contentTags !== undefined) {
		if (!Array.isArray(input.contentTags)) {
			throw new BrandingReviewError('branding_content_tag_invalid', 'contentTags must be an array');
		}
		for (const tag of input.contentTags) {
			if (!CONTENT_TAG_SET.has(String(tag ?? '').trim().toLowerCase())) {
				throw new BrandingReviewError('branding_content_tag_invalid', `Unknown content tag: ${String(tag)}`);
			}
		}
	}
	if (input.dismissedFlags !== undefined) {
		if (!Array.isArray(input.dismissedFlags)) {
			throw new BrandingReviewError('branding_dismissed_flag_invalid', 'dismissedFlags must be an array');
		}
		for (const flag of input.dismissedFlags) {
			if (!CONTEXT_FLAG_SET.has(String(flag ?? '').trim().toLowerCase())) {
				throw new BrandingReviewError('branding_dismissed_flag_invalid', `Unknown context flag: ${String(flag)}`);
			}
		}
	}
	if (
		input.decision === 'approved' &&
		!['verified', 'needs_review'].includes(input.researchStatus ?? 'pending')
	) {
		throw new BrandingReviewError(
			'branding_research_validation_required',
			'Validate the label with SIGNAL before approving it'
		);
	}
}

/**
 * `updated_at` is the compare-and-set token. Millisecond-resolution ISO
 * timestamps can repeat when two writes land in the same tick, which would let
 * a stale revision compare equal to the newest write. Advance monotonically.
 */
export function nextUpdatedAt(previous: string | undefined): string {
	const now = Date.now();
	const previousMs = previous ? Date.parse(previous) : Number.NaN;
	return new Date(
		Number.isFinite(previousMs) && previousMs >= now ? previousMs + 1 : now
	).toISOString();
}

export function resolveBrandingDatabasePath(): string {
	return process.env.MEDIA_STUDIO_BRANDING_DB_PATH ??
		resolve(process.cwd(), '.media-studio/branding-reviews.db');
}

export function openBrandingReviewStore(path = resolveBrandingDatabasePath()) {
	mkdirSync(dirname(path), { recursive: true });
	const db = new Database(path);
	applySqlitePragmas(db);
	db.exec(CREATE_TABLE);
	db.exec('CREATE INDEX IF NOT EXISTS idx_branding_reviews_updated_at ON branding_reviews(updated_at DESC);');
	const cols = db.prepare('PRAGMA table_info(branding_reviews)').all() as Array<{ name: string }>;
	if (!cols.some((c) => c.name === 'is_premiere')) {
		db.exec('ALTER TABLE branding_reviews ADD COLUMN is_premiere INTEGER NOT NULL DEFAULT 0');
	}
	if (!cols.some((c) => c.name === 'content_tags_json')) {
		db.exec("ALTER TABLE branding_reviews ADD COLUMN content_tags_json TEXT NOT NULL DEFAULT '[]'");
	}
	if (!cols.some((c) => c.name === 'dismissed_flags_json')) {
		db.exec("ALTER TABLE branding_reviews ADD COLUMN dismissed_flags_json TEXT NOT NULL DEFAULT '[]'");
	}

	if (!cols.some((c) => c.name === 'approved_render')) {
		db.exec('ALTER TABLE branding_reviews ADD COLUMN approved_render TEXT');
	}

	const upsertStatement = db.prepare(`
		INSERT INTO branding_reviews (
			source_sha256, source_path, title, artist, handle, platform, template,
			decision, note, reviewer_name, research_status, research_json, is_premiere, content_tags_json, dismissed_flags_json, updated_at
		) VALUES (
			@source_sha256, @source_path, @title, @artist, @handle, @platform, @template,
			@decision, @note, @reviewer_name, @research_status, @research_json, @is_premiere, @content_tags_json, @dismissed_flags_json, @updated_at
		)
		ON CONFLICT(source_sha256) DO UPDATE SET
			source_path = excluded.source_path,
			title = excluded.title,
			artist = excluded.artist,
			handle = excluded.handle,
			platform = excluded.platform,
			template = excluded.template,
			decision = excluded.decision,
			approved_render = CASE WHEN excluded.decision = 'approved' THEN approved_render ELSE NULL END,
			note = excluded.note,
			reviewer_name = excluded.reviewer_name,
			research_status = excluded.research_status,
			research_json = excluded.research_json,
			is_premiere = excluded.is_premiere,
			content_tags_json = excluded.content_tags_json,
			dismissed_flags_json = excluded.dismissed_flags_json,
			updated_at = excluded.updated_at
	`);

	function parse(row: Record<string, unknown>): BrandingReviewRecord {
		let research: Record<string, unknown> = {};
		try {
			const parsed = JSON.parse(String(row.research_json ?? '{}'));
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) research = parsed;
		} catch {
			// Never replace corrupt evidence with a fabricated summary.
			research = { corrupt: true };
		}
		return {
			approvedRender: typeof row.approved_render === 'string' ? row.approved_render : null,
			sourceSha256: String(row.source_sha256),
			sourcePath: String(row.source_path),
			title: String(row.title),
			artist: String(row.artist),
			handle: String(row.handle ?? ''),
			platform: String(row.platform ?? 'X'),
			template: String(row.template ?? 'collection-standard'),
			decision: String(row.decision ?? 'pending') as BrandingDecision,
			note: String(row.note ?? ''),
			reviewerName: String(row.reviewer_name ?? ''),
			researchStatus: String(row.research_status ?? 'pending') as BrandingResearchStatus,
			research,
			isPremiere: Boolean(Number(row.is_premiere ?? 0)),
			contentTags: parseBrandingContentTags(row.content_tags_json),
			dismissedFlags: parseBrandingContextFlags(row.dismissed_flags_json),
			updatedAt: String(row.updated_at)
		};
	}

	function getRecord(sourceSha256: string): BrandingReviewRecord | null {
		const row = db.prepare('SELECT * FROM branding_reviews WHERE source_sha256 = ?').get(
			sourceSha256
		) as Record<string, unknown> | undefined;
		return row ? parse(row) : null;
	}

	return {
		list(): BrandingReviewRecord[] {
			return (db.prepare('SELECT * FROM branding_reviews ORDER BY updated_at DESC').all() as Record<
				string,
				unknown
			>[]).map(parse);
		},
		get: getRecord,
		upsert(input: BrandingReviewInput): BrandingReviewRecord {
			assertRecord(input);
			const now = new Date().toISOString();
			upsertStatement.run({
				source_sha256: input.sourceSha256,
				source_path: input.sourcePath,
				title: input.title.trim(),
				artist: input.artist.trim(),
				handle: input.handle?.trim() ?? '',
				platform: input.platform?.trim() || 'X',
				template: input.template?.trim() || 'collection-standard',
				decision: input.decision ?? 'pending',
				note: input.note?.slice(0, 2000) ?? '',
				reviewer_name: input.reviewerName?.trim().slice(0, 120) ?? '',
				research_status: input.researchStatus ?? 'pending',
				research_json: JSON.stringify(input.research ?? {}),
				is_premiere: input.isPremiere ? 1 : 0,
				content_tags_json: JSON.stringify(normalizeBrandingContentTags(input.contentTags)),
				dismissed_flags_json: JSON.stringify(normalizeBrandingContextFlags(input.dismissedFlags)),
				updated_at: now
			});
			const saved = getRecord(input.sourceSha256);
			if (!saved) throw new BrandingReviewError('branding_review_not_saved', 'Review did not persist');
			return saved;
		},
		/**
		 * Research-only compare-and-set. `validateBrandingReviews` is advisory:
		 * it must never overwrite a newer saved label, so it writes only the
		 * research columns and only while the row still carries the revision it
		 * read. A stale token returns null (skip that row, keep validating the
		 * rest) instead of throwing.
		 */
		compareAndSetResearch(input: {
			sourceSha256: string;
			expectedUpdatedAt: string;
			researchStatus: BrandingResearchStatus;
			research: unknown;
		}): BrandingReviewRecord | null {
			if (!BRANDING_RESEARCH_STATUSES.includes(input.researchStatus)) {
				throw new BrandingReviewError('branding_research_status_invalid', 'Unknown research status');
			}
			const research_json = JSON.stringify(input.research ?? {});
			const write = db.transaction((): string | null => {
				const current = db
					.prepare('SELECT updated_at FROM branding_reviews WHERE source_sha256 = ?')
					.get(input.sourceSha256) as { updated_at: string } | undefined;
				if (!current || current.updated_at !== input.expectedUpdatedAt) return null;
				const updated_at = nextUpdatedAt(current.updated_at);
				const result = db
					.prepare(
						`UPDATE branding_reviews SET
						  research_status = @research_status, research_json = @research_json,
						  updated_at = @updated_at
						 WHERE source_sha256 = @source_sha256 AND updated_at = @expected_updated_at`
					)
					.run({
						source_sha256: input.sourceSha256,
						research_status: input.researchStatus,
						research_json,
						updated_at,
						expected_updated_at: current.updated_at
					});
				return result.changes === 1 ? updated_at : null;
			});
			const updatedAt = write.immediate();
			return updatedAt ? getRecord(input.sourceSha256) : null;
		},
		/**
		 * Atomically promotes a `needs_correction` review to `pending` (Needs Review)
		 * after a verified re-brand completes. Never alters `approved`, `held`, or
		 * handle-less rows, and preserves all operator-edited label fields intact.
		 */
		promoteNeedsCorrectionToPending(sourceSha256: string): BrandingReviewRecord | null {
			const write = db.transaction((): string | null => {
				const current = db
					.prepare('SELECT decision, handle, updated_at FROM branding_reviews WHERE source_sha256 = ?')
					.get(sourceSha256) as { decision: string; handle: string; updated_at: string } | undefined;
				if (!current || current.decision !== 'needs_correction' || !current.handle.trim()) {
					return null;
				}
				const updated_at = nextUpdatedAt(current.updated_at);
				const result = db
					.prepare(
						`UPDATE branding_reviews SET decision = 'pending', updated_at = @updated_at
						 WHERE source_sha256 = @source_sha256 AND decision = 'needs_correction' AND updated_at = @expected_updated_at`
					)
					.run({
						source_sha256: sourceSha256,
						updated_at,
						expected_updated_at: current.updated_at
					});
				return result.changes === 1 ? updated_at : null;
			});
			const updatedAt = write.immediate();
			return updatedAt ? getRecord(sourceSha256) : null;
		},
		close(): void {
			db.close();
		}
	};
}

export type BrandingReviewStore = ReturnType<typeof openBrandingReviewStore>;
