// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';
export const PUBLISHING_DRAFT_SCHEMA = 'showrunner-publishing-draft/v1';
export const PUBLISHING_RELEASE_SCHEMA = 'showrunner-publishing-release/v1';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const publicText = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.refine(
			(value) =>
				!/(?:file:\/\/|(?:^|\s)[a-z]:[\\/]|\/(?:Users|Volumes|private|tmp|home)\/)/iu.test(value),
			'Public metadata must omit private filesystem paths'
		);
const requiredText = (max: number) =>
	publicText(max).refine((value) => value.length > 0, 'Required');
export const publishingReviewStatus = z.enum(['pending', 'approved', 'rejected']);
export type PublishingReviewStatus = z.infer<typeof publishingReviewStatus>;
const relativePath = z
	.string()
	.min(1)
	.max(1000)
	.refine(
		(path) =>
			!path.includes('\\') &&
			!path.includes('\0') &&
			!path.startsWith('/') &&
			path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
		'Use a path relative to the release package'
	);
const fileSchema = z
	.object({
		relativePath,
		sha256: hash,
		bytes: z
			.number()
			.int()
			.positive()
			.max(4 * 1024 ** 3)
	})
	.strict();
const artworkSchema = fileSchema
	.extend({ review: publishingReviewStatus.default('pending') })
	.strict();
const description = z.object({ en: publicText(8000), es: publicText(8000) }).strict();
export const publishingReleaseSchema = z
	.object({
		schema: z.literal(PUBLISHING_RELEASE_SCHEMA),
		releaseId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,100}$/),
		destination: z.literal('aethrmusik'),
		artistHandle: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/),
		artist: requiredText(200),
		title: requiredText(300),
		description: description.default({ en: '', es: '' }),
		releaseDate: z
			.string()
			.regex(/^\d{4}-\d{2}-\d{2}$/)
			.refine((value) => {
				const parsed = new Date(value + 'T00:00:00Z');
				return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
			}, 'Use a valid calendar date')
			.nullable()
			.default(null),
		review: z
			.object({ metadata: publishingReviewStatus.default('pending') })
			.strict()
			.default({ metadata: 'pending' }),
		albumArtwork: artworkSchema,
		tracks: z
			.array(
				z
					.object({
						order: z.number().int().positive().max(100),
						title: requiredText(300),
						artist: requiredText(200),
						genre: requiredText(200),
						tags: z.array(requiredText(100)).max(20),
						description,
						explicit: z.boolean().nullable().default(null),
						language: publicText(80).nullable().default(null),
						isrc: z
							.string()
							.regex(/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/)
							.nullable()
							.default(null),
						source: z
							.object({
								trackId: requiredText(200),
								versionId: requiredText(200),
								masterSha256: hash,
								snapshotSha256: hash
							})
							.strict(),
						audio: fileSchema
							.extend({ durationSeconds: z.number().finite().positive().max(86400) })
							.strict(),
						artwork: artworkSchema,
						review: z
							.object({
								listening: publishingReviewStatus,
								rights: publishingReviewStatus,
								explicit: publishingReviewStatus,
								metadata: publishingReviewStatus.default('pending')
							})
							.strict()
					})
					.strict()
			)
			.min(1)
			.max(100)
	})
	.strict()
	.superRefine((release, context) => {
		const ids = new Set<string>();
		for (const [index, track] of release.tracks.entries()) {
			if (track.order !== index + 1)
				context.addIssue({
					code: 'custom',
					path: ['tracks', index, 'order'],
					message: 'Track order must be consecutive from one'
				});
			if (ids.has(track.source.trackId))
				context.addIssue({
					code: 'custom',
					path: ['tracks', index, 'source', 'trackId'],
					message: 'A source track may appear once'
				});
			ids.add(track.source.trackId);
			if (track.review.explicit === 'approved' && track.explicit === null)
				context.addIssue({
					code: 'custom',
					path: ['tracks', index, 'explicit'],
					message: 'Choose clean or explicit before approving the content flag'
				});
			if (track.audio.sha256 !== track.source.masterSha256)
				context.addIssue({
					code: 'custom',
					path: ['tracks', index, 'audio'],
					message: 'Upload audio must preserve the pinned master bytes'
				});
		}
	});
export type PublishingRelease = z.infer<typeof publishingReleaseSchema>;
export function publishingReadiness(release: PublishingRelease) {
	const approved = (value: PublishingReviewStatus) => value === 'approved';
	const readyTracks = release.tracks.filter(
		(track) => Object.values(track.review).every(approved) && approved(track.artwork.review)
	).length;
	return {
		totalTracks: release.tracks.length,
		readyTracks,
		albumArtworkApproved: approved(release.albumArtwork.review),
		ready:
			readyTracks === release.tracks.length &&
			approved(release.albumArtwork.review) &&
			approved(release.review.metadata),
		durationSeconds: release.tracks.reduce((total, track) => total + track.audio.durationSeconds, 0)
	};
}
/** Upload-facing metadata has no local paths or internal source identifiers. */
export function publicPublishingMetadata(release: PublishingRelease) {
	return {
		schema: 'showrunner-publishing-metadata/v1',
		releaseId: release.releaseId,
		destination: release.destination,
		title: release.title,
		artist: release.artist,
		artistHandle: release.artistHandle,
		description: release.description,
		releaseDate: release.releaseDate,
		review: publishingReadiness(release),
		albumArtwork: { sha256: release.albumArtwork.sha256, review: release.albumArtwork.review },
		tracks: release.tracks.map((track) => ({
			order: track.order,
			title: track.title,
			artist: track.artist,
			genre: track.genre,
			tags: track.tags,
			description: track.description,
			explicit: track.explicit,
			language: track.language,
			isrc: track.isrc,
			durationSeconds: track.audio.durationSeconds,
			audioSha256: track.audio.sha256,
			artworkSha256: track.artwork.sha256,
			review: { ...track.review, artwork: track.artwork.review }
		}))
	};
}
