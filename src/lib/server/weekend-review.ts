// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { matchesReview } from '../review-queue/branding';
import type { BrandingReviewItem } from './branding-service';
import { sha256FileSync } from './branding-inventory';
import { BrandingReviewError } from './branding-reviews';

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const schema = z
	.object({
		id: z.string().uuid(),
		entries: z
			.array(
				z.object({
					source: digest,
					preview: digest,
					identity: digest,
					profile: z.string().max(240).optional(),
					sheet: z.string().max(240).optional()
				})
			)
			.min(1)
			.max(500)
	})
	.refine((v) => new Set(v.entries.map((e) => e.source)).size === v.entries.length);
export type WeekendBatch = z.infer<typeof schema>;
const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const pathFor = (root: string, artifacts: string) =>
	join(artifacts, 'review-batches', hash(resolve(root)) + '.json');
const identity = (i: BrandingReviewItem) =>
	hash(
		JSON.stringify([
			i.creatorDid,
			i.contentDid,
			i.splitSheetId,
			i.creditRevision,
			i.label.title,
			i.label.artist,
			i.label.handle,
			i.label.template
		])
	);
export function readBatch(root: string, artifacts: string): WeekendBatch | null {
	const path = pathFor(root, artifacts);
	if (!existsSync(path)) return null;
	return schema.parse(JSON.parse(readFileSync(path, 'utf8')));
}
export function weekendCandidates(items: BrandingReviewItem[]) {
	const seen = new Set<string>();
	return items
		.filter((i) => {
			if (
				i.decision !== 'pending' ||
				!matchesReview(i, 'ready') ||
				!i.previewSha256 ||
				seen.has(i.sourceSha256)
			)
				return false;
			seen.add(i.sourceSha256);
			return true;
		})
		.sort((a, b) => Number(!!b.creditNameReview) - Number(!!a.creditNameReview));
}
export function annotateBatch(items: BrandingReviewItem[], batch: WeekendBatch) {
	const index = new Map(items.map((i) => [i.sourceSha256, i]));
	const missing: number[] = [];
	batch.entries.forEach((e, n) => {
		const i = index.get(e.source);
		if (!i) {
			missing.push(n + 1);
			return;
		}
		i.weekendPosition = n + 1;
		i.weekendChanged =
			i.previewSha256 !== e.preview ||
			identity(i) !== e.identity ||
			!matchesReview({ ...i, decision: 'pending' }, 'ready');
		if (!i.weekendChanged) {
			i.creditProfile = e.profile;
			i.creditSheetName = e.sheet;
		}
	});
	return { id: batch.id, total: batch.entries.length, missing };
}
// Explicit local operation. Never widen a saved collection as new items arrive.
export function pinBatch(
	root: string,
	artifacts: string,
	items: BrandingReviewItem[],
	expectedId: string | null,
	names = new Map<string, { profile: string; sheet: string }>()
) {
	const rows = weekendCandidates(items);
	if (!rows.length || rows.length > 500)
		throw new BrandingReviewError('batch_size', 'Choose between 1 and 500 eligible previews.', 422);
	const batch = schema.parse({
		id: randomUUID(),
		entries: rows.map((i) => {
			if (
				!i.brandedPath ||
				sha256FileSync(i.brandedPath) !== i.previewSha256 ||
				sha256FileSync(i.filePath) !== i.sourceSha256
			)
				throw new BrandingReviewError(
					'branding_preview_changed',
					'A media file changed. Reload and check the affected render.',
					409
				);
			return {
				source: i.sourceSha256,
				preview: i.previewSha256,
				identity: identity(i),
				...names.get(i.sourceSha256)
			};
		})
	});
	const dir = join(artifacts, 'review-batches');
	mkdirSync(dir, { recursive: true });
	const path = pathFor(root, artifacts),
		temp = join(dir, batch.id + '.tmp');
	writeFileSync(temp, JSON.stringify(batch), { flag: 'wx', mode: 0o600 });
	try {
		if ((readBatch(root, artifacts)?.id ?? null) !== expectedId)
			throw new BrandingReviewError(
				'batch_stale',
				'A reviewer changed the collection. Reload before replacing it.',
				409
			);
		renameSync(temp, path);
	} finally {
		rmSync(temp, { force: true });
	}
	return batch;
}
