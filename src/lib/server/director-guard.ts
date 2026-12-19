// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// The link survives pausing the hourly worker. Pausing must never lift the
// restriction on an OCME preview or re-enable broad automatic branding.
function linkedRoot(): string | null {
	const db = process.env.MEDIA_STUDIO_DB_PATH;
	if (!db || process.env.MEDIA_STUDIO_DESKTOP_RUNTIME !== '1') return null;
	const root = dirname(resolve(db));
	return existsSync(join(root, 'director-intake.json')) ? root : null;
}

export function directorManaged(): boolean {
	return linkedRoot() !== null;
}

export function protectedDigests(): ReadonlySet<string> | null {
	const root = linkedRoot();
	if (!root) return null;
	const path = join(root, 'director-preview-only.json');
	// Older installations still have the source and tag checks.
	if (!existsSync(path)) return new Set<string>();
	const rows: unknown = JSON.parse(readFileSync(path, 'utf8'));
	if (
		!Array.isArray(rows) ||
		!rows.every((h) => typeof h === 'string' && /^[a-f0-9]{64}$/u.test(h))
	)
		throw new Error('Invalid director preview list. Refresh intake before editing labels.');
	return new Set<string>(rows);
}

export interface ReviewSource {
	sourceSha256: string;
	filePath: string;
	showrunnerBaseUrl?: string | null;
	title?: string;
	description?: string | null;
	keywords?: string[] | string | null;
	sourceType?: string;
	registryContentStatus?: string;
}

export function isPreviewOnly(item: ReviewSource, protectedFiles: ReadonlySet<string> | null) {
	if (protectedFiles === null) return false;
	return (
		protectedFiles.has(item.sourceSha256) ||
		item.sourceType === 'ocmeco' ||
		item.registryContentStatus === 'pending_deletion' ||
		/(?:^|[\\/])(?:www\.)?ocmeco\.org[\\/]/iu.test(item.filePath) ||
		/^https?:\/\/(?:[\w-]+\.)*ocmeco\.org(?:[/:]|$)/iu.test(item.showrunnerBaseUrl ?? '') ||
		/ocme/iu.test(String(item.keywords ?? '')) ||
		/#ocme/iu.test([item.title, item.description].join(' '))
	);
}
