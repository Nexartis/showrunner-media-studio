// SPDX-License-Identifier: MIT
import type { BrandingReviewItem } from '../server/branding-service';

export const reviewFilters = [
	'review',
	'weekend',
	'ready',
	'no_handle',
	'flagged',
	'premiere',
	'bumper',
	'short_film',
	'episodic_short',
	'advisory',
	'held',
	'rejected',
	'approved',
	'branded',
	'unbranded',
	'needs_correction',
	'all',
	'test'
] as const;
export type ReviewFilter = (typeof reviewFilters)[number];
export const reviewSorts = [
	'inventory',
	'priority',
	'updated',
	'artist',
	'title',
	'longest',
	'shortest'
] as const;
export const reviewSignals = [
	'explicit_title_review',
	'duration_over_10m',
	'duration_under_30s',
	'missing_audio_stream',
	'missing_video_stream',
	'registry_hold',
	'below_720p',
	'vertical_aspect',
	'probe_error',
	'blocked',
	'needs_review',
	'unavailable',
	'unanalyzed'
] as const;
export interface ReviewQuery {
	filter?: ReviewFilter;
	sort?: (typeof reviewSorts)[number];
	signal?: (typeof reviewSignals)[number];
	query?: string;
}

export function isFlagged(item: BrandingReviewItem) {
	return Boolean(
		item.registryHold ||
		item.contextFlags?.length ||
		item.probeError ||
		item.analysis?.safetyStatus === 'needs_review' ||
		item.analysis?.safetyStatus === 'blocked'
	);
}

export function approvalBlocker(item: BrandingReviewItem): string | null {
	if (item.registryHold)
		return 'Registry hold. Confirm the current source and rights before proceeding.';
	if (item.isTest) return 'Test media cannot enter the broadcast library.';
	if (item.probeError === 'missing_video_stream')
		return 'No video stream. Request the video master or route this source to audio.';
	if (item.probeError) return 'Resolve the source probe error before approval.';
	if (item.analysis?.safetyStatus === 'blocked') return 'Safety analysis blocked this video.';
	if (!item.brandedPath) return 'Render a branded preview before approving.';
	if (!item.label.handle.trim()) return 'Add a creator handle before approving.';
	if (!['verified', 'needs_review'].includes(item.researchStatus))
		return 'Validate the label before approving.';
	return null;
}

export function matchesReview(item: BrandingReviewItem, filter: ReviewFilter): boolean {
	if (filter === 'test') return Boolean(item.isTest);
	if (item.isTest) return false;
	const active = item.decision === 'pending' || item.decision === 'needs_correction';
	const tags = item.contentTags ?? [];
	switch (filter) {
		case 'all':
			return true;
		case 'weekend':
			return Boolean(item.weekendPosition) && item.decision === 'pending';
		case 'review':
			return active;
		case 'ready':
			return (
				active &&
				!isFlagged(item) &&
				!approvalBlocker(item) &&
				item.analysis?.safetyStatus === 'clear'
			);
		case 'flagged':
			return active && isFlagged(item);
		case 'no_handle':
			return active && !item.label.handle.trim();
		case 'branded':
			return Boolean(item.brandedPath);
		case 'unbranded':
			return !item.brandedPath;
		case 'premiere':
			return Boolean(item.isPremiere);
		case 'bumper':
			return item.label.template === 'bumper' || tags.includes('bumper');
		case 'short_film':
		case 'episodic_short':
			return tags.includes(filter);
		case 'advisory':
			return tags.some((tag) => !['bumper', 'short_film', 'episodic_short'].includes(tag));
		default:
			return item.decision === filter;
	}
}

function priority(item: BrandingReviewItem) {
	if (item.analysis?.safetyStatus === 'blocked' || item.probeError) return 0;
	if (isFlagged(item)) return 1;
	if (!item.label.handle.trim()) return 2;
	return matchesReview(item, 'ready') ? 4 : 3;
}

export function queryReviews(items: readonly BrandingReviewItem[], options: ReviewQuery = {}) {
	const { filter = 'all', signal, sort = 'inventory' } = options;
	const needle = options.query?.trim().toLowerCase();
	const rows = items.filter((item) => {
		if (!matchesReview(item, filter)) return false;
		if (
			signal &&
			!(item.contextFlags ?? []).includes(signal) &&
			!(signal === 'registry_hold' && item.registryHold) &&
			!(signal === 'missing_video_stream' && item.probeError === signal) &&
			!(signal === 'probe_error' && item.probeError) &&
			(item.analysis?.safetyStatus ?? 'unanalyzed') !== signal
		)
			return false;
		if (!needle) return true;
		const fields = [
			item.fileName,
			item.label.title,
			item.label.artist,
			item.label.handle,
			item.reviewerName,
			item.note,
			item.showrunnerName,
			item.contentDid,
			item.creatorDid,
			item.sourceSha256,
			...(item.contentTags ?? []),
			...(item.contextFlags ?? [])
		]
			.join(' ')
			.toLowerCase();
		return fields.includes(needle) || fields.replaceAll('_', ' ').includes(needle);
	});
	if (filter === 'weekend')
		return rows.sort((a, b) => (a.weekendPosition ?? 0) - (b.weekendPosition ?? 0));
	if (sort === 'inventory') return rows;
	return rows.sort((a, b) => {
		let difference: number;
		switch (sort) {
			case 'priority':
				difference = priority(a) - priority(b);
				break;
			case 'updated':
				difference = (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
				break;
			case 'title':
			case 'artist':
				difference = a.label[sort].localeCompare(b.label[sort], 'en', {
					numeric: true,
					sensitivity: 'base'
				});
				break;
			default:
				if (a.durationSeconds == null || b.durationSeconds == null) {
					difference = Number(a.durationSeconds == null) - Number(b.durationSeconds == null);
				} else difference = (a.durationSeconds - b.durationSeconds) * (sort === 'longest' ? -1 : 1);
		}
		return difference || a.sourceSha256.localeCompare(b.sourceSha256);
	});
}
