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

export const DIRECTOR_CHECK_STALE_MS = 90 * 60 * 1000;

export function directorManaged(): boolean {
	return linkedRoot() !== null;
}

/**
 * Returns true when a linked desktop explicitly enables AIMV branding in
 * `director-intake.json` (`enabled: true, brandAimv: true`) but the external
 * hourly check (`director-intake-status.json`) is missing or overdue (>90m).
 * Studio's built-in Auto-Pilot can then carry out AIMV labeling & preview
 * branding automatically while `protectedDigests()` / `isPreviewOnly()` keep
 * OCME items strictly preview-only.
 */
export function shouldAutopilotBrandAimv(nowMs: number = Date.now()): boolean {
	const root = linkedRoot();
	if (!root) return false;
	try {
		const raw = JSON.parse(readFileSync(join(root, 'director-intake.json'), 'utf8')) as {
			enabled?: unknown;
			brandAimv?: unknown;
		};
		if (raw?.enabled !== true || raw?.brandAimv !== true) return false;
	} catch {
		return false;
	}
	const statusPath = join(root, 'director-intake-status.json');
	if (!existsSync(statusPath)) return true;
	try {
		const status = JSON.parse(readFileSync(statusPath, 'utf8')) as { checkedAt?: unknown };
		const checkedMs = typeof status?.checkedAt === 'string' ? Date.parse(status.checkedAt) : NaN;
		if (!Number.isFinite(checkedMs)) return true;
		return nowMs - checkedMs > DIRECTOR_CHECK_STALE_MS;
	} catch {
		return true;
	}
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
