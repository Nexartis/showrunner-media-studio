// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';

import { RESEARCH_VALIDATION_STATUSES } from './research-validation';

export const BRANDING_RESEARCH_STATUSES = ['pending', ...RESEARCH_VALIDATION_STATUSES] as const;
export type BrandingResearchStatus = (typeof BRANDING_RESEARCH_STATUSES)[number];

export const BRANDING_DECISIONS = ['pending', 'approved', 'needs_correction', 'held'] as const;
export type BrandingDecision = (typeof BRANDING_DECISIONS)[number];

export interface BrandingReviewRecord {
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
  template TEXT NOT NULL DEFAULT 'aimvs-music-video-v1',
  decision TEXT NOT NULL DEFAULT 'pending',
  note TEXT NOT NULL DEFAULT '',
  reviewer_name TEXT NOT NULL DEFAULT '',
  research_status TEXT NOT NULL DEFAULT 'pending',
  research_json TEXT NOT NULL DEFAULT '{}',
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
	if (input.handle && !/^X: @[A-Za-z0-9_]{1,15}$/.test(input.handle)) {
		throw new BrandingReviewError(
			'branding_handle_invalid',
			'Use X: @handle or leave the handle blank for review'
		);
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

export function openBrandingReviewStore(
	path = process.env.MEDIA_STUDIO_BRANDING_DB_PATH ??
		resolve(process.cwd(), '.media-studio/branding-reviews.db')
) {
	mkdirSync(dirname(path), { recursive: true });
	const db = new Database(path);
	db.pragma('journal_mode = WAL');
	db.pragma('busy_timeout = 5000');
	db.exec(CREATE_TABLE);

	const upsertStatement = db.prepare(`
		INSERT INTO branding_reviews (
			source_sha256, source_path, title, artist, handle, platform, template,
			decision, note, reviewer_name, research_status, research_json, updated_at
		) VALUES (
			@source_sha256, @source_path, @title, @artist, @handle, @platform, @template,
			@decision, @note, @reviewer_name, @research_status, @research_json, @updated_at
		)
		ON CONFLICT(source_sha256) DO UPDATE SET
			source_path = excluded.source_path,
			title = excluded.title,
			artist = excluded.artist,
			handle = excluded.handle,
			platform = excluded.platform,
			template = excluded.template,
			decision = excluded.decision,
			note = excluded.note,
			reviewer_name = excluded.reviewer_name,
			research_status = excluded.research_status,
			research_json = excluded.research_json,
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
			sourceSha256: String(row.source_sha256),
			sourcePath: String(row.source_path),
			title: String(row.title),
			artist: String(row.artist),
			handle: String(row.handle ?? ''),
			platform: String(row.platform ?? 'X'),
			template: String(row.template ?? 'aimvs-music-video-v1'),
			decision: String(row.decision ?? 'pending') as BrandingDecision,
			note: String(row.note ?? ''),
			reviewerName: String(row.reviewer_name ?? ''),
			researchStatus: String(row.research_status ?? 'pending') as BrandingResearchStatus,
			research,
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
				template: input.template?.trim() || 'aimvs-music-video-v1',
				decision: input.decision ?? 'pending',
				note: input.note?.slice(0, 2000) ?? '',
				reviewer_name: input.reviewerName?.trim().slice(0, 120) ?? '',
				research_status: input.researchStatus ?? 'pending',
				research_json: JSON.stringify(input.research ?? {}),
				updated_at: now
			});
			const saved = getRecord(input.sourceSha256);
			if (!saved) throw new BrandingReviewError('branding_review_not_saved', 'Review did not persist');
			return saved;
		},
		close(): void {
			db.close();
		}
	};
}

export type BrandingReviewStore = ReturnType<typeof openBrandingReviewStore>;
