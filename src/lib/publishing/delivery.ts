// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';
import { publishingReadiness, type PublishingRelease } from './release.ts';

export const publishingDestinationSchema = z.enum(['aethrmusik', 'soundcloud', 'mixcloud']);
export type PublishingDestination = z.infer<typeof publishingDestinationSchema>;

export const publishingDestinations = {
	aethrmusik: {
		label: 'AethrMusik',
		album: 'Guided album upload and visibility confirmation.',
		mix: 'Keep the continuous mix with its own release assets.',
		video: 'Guided teaser countdown and a separate full replay after the channel screening.',
		href: 'https://aethrmusik.com/premieres'
	},
	soundcloud: {
		label: 'SoundCloud',
		album: 'Prepare individual tracks and an ordered collection.',
		mix: 'Prepare a separate continuous audio upload.',
		video: 'Link to the video replay from the audio description.',
		href: 'https://developers.soundcloud.com/docs'
	},
	mixcloud: {
		label: 'Mixcloud',
		album: 'Prepare individual tracks. Each track has its own upload.',
		mix: 'Prepare a show from the continuous audio master and verified timed tracklist.',
		video: 'Link to the external replay. Mixcloud Live archives audio.',
		href: 'https://www.mixcloud.com/developers/'
	}
} satisfies Record<
	PublishingDestination,
	{
		label: string;
		album: string;
		mix: string;
		video: string;
		href: string;
	}
>;

export function publishingDestinationPlan(
	release: PublishingRelease,
	destination: PublishingDestination
) {
	const review = publishingReadiness(release);
	const blockers = [];
	if (!review.ready)
		blockers.push('Finish the saved release reviews before handing off these files.');
	for (const track of release.tracks) {
		if (destination === 'aethrmusik' && track.audio.bytes > 250000000)
			blockers.push(`Track ${track.order} exceeds AethrMusik’s observed 250 MB audio limit.`);
		if (destination === 'soundcloud' && track.audio.bytes > 4_000_000_000)
			blockers.push(`Track ${track.order} exceeds SoundCloud’s 4 GB audio limit.`);
		if (destination === 'mixcloud' && track.audio.durationSeconds >= 15 * 60)
			blockers.push(
				`Track ${track.order} exceeds Mixcloud’s individual-track duration. Review it separately.`
			);
	}
	return {
		destination,
		...publishingDestinations[destination],
		albumHandoff: destination === 'mixcloud' ? 'individual-tracks' : 'ordered-release',
		operation: destination === 'aethrmusik' ? 'guided' : 'preparation-only',
		review,
		ready: blockers.length === 0,
		blockers
	} as const;
}

const isAethrHost = (url: URL) => ['aethrmusik.com', 'www.aethrmusik.com'].includes(url.hostname);
const aethrVideoWatch = (url: URL) =>
	isAethrHost(url) &&
	url.pathname === '/musicvideos' &&
	/^#\/watch\/[a-f0-9-]{36}$/iu.test(url.hash);
const stableUrl = z
	.url()
	.max(1000)
	.refine((value) => {
		if (!URL.canParse(value)) return false;
		const url = new URL(value);
		return (
			url.protocol === 'https:' &&
			!url.port &&
			!url.username &&
			!url.password &&
			!url.search &&
			(!url.hash || aethrVideoWatch(url))
		);
	}, 'Use a canonical HTTPS link without access parameters.');
const timestamp = z.iso
	.datetime({ offset: true })
	.refine((value) => Number.isFinite(Date.parse(value)));
const observation = { url: stableUrl, observedAt: timestamp };
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const publishingLaunchEvidenceSchema = z.discriminatedUnion('step', [
	z.strictObject({ ...observation, step: z.literal('album-staged') }),
	z.strictObject({ ...observation, step: z.literal('teaser-scheduled'), scheduledAt: timestamp }),
	z.strictObject({
		...observation,
		step: z.literal('teaser-thumbnail-checked'),
		thumbnailSha256: digest
	}),
	z.strictObject({ ...observation, step: z.literal('channel-on-air'), programSha256: digest }),
	z.strictObject({ ...observation, step: z.literal('album-public') }),
	z.strictObject({
		...observation,
		step: z.literal('teaser-caption-checked'),
		albumUrl: stableUrl
	}),
	z.strictObject({ ...observation, step: z.literal('channel-ended') }),
	z.strictObject({ ...observation, step: z.literal('replay-public'), programSha256: digest })
]);

export type PublishingLaunchEvidence = z.infer<typeof publishingLaunchEvidenceSchema>;
export type PublishingLaunchStep = PublishingLaunchEvidence['step'];
export type RecordedLaunchEvidence = PublishingLaunchEvidence & {
	recordedAt: string;
	releaseRevision: number;
	releaseSha256: string;
};

export const publishingLaunchSteps = {
	'album-staged': {
		label: 'Album staged privately',
		action: 'Record private album',
		detail: 'Confirm the saved album, track order and private visibility in AethrMusik.'
	},
	'teaser-scheduled': {
		label: 'Teaser countdown scheduled',
		action: 'Record countdown',
		detail: 'Open the countdown and check its exact time. Aethr’s countdown belongs to the teaser.'
	},
	'teaser-thumbnail-checked': {
		label: 'Teaser thumbnail checked',
		action: 'Record thumbnail check',
		detail:
			'Reload the same countdown and check the crop, both performers and both release headlines.'
	},
	'channel-on-air': {
		label: 'Channel playing the set',
		action: 'Record on-air check',
		detail:
			'Confirm the channel is playing this set. A scheduled time alone does not establish playout.'
	},
	'album-public': {
		label: 'Album opened publicly',
		action: 'Record public album',
		detail:
			'Make the staged album public in AethrMusik. Check the same link and a track while signed out.'
	},
	'teaser-caption-checked': {
		label: 'Teaser links to the public album',
		action: 'Record caption check',
		detail:
			'Add the working album link to the teaser and check the caption on the existing countdown.'
	},
	'channel-ended': {
		label: 'Channel screening ended',
		action: 'Record screening end',
		detail: 'Confirm that the channel has finished showing this set.'
	},
	'replay-public': {
		label: 'Full replay opened publicly',
		action: 'Record public replay',
		detail:
			'Upload the full film as a regular video and confirm it plays publicly after the channel screening.'
	}
} satisfies Record<PublishingLaunchStep, { label: string; action: string; detail: string }>;

export const publishingLaunchPrerequisites = {
	'album-staged': [],
	'teaser-scheduled': [],
	'teaser-thumbnail-checked': ['teaser-scheduled'],
	'channel-on-air': ['teaser-scheduled'],
	'album-public': ['album-staged', 'channel-on-air'],
	'teaser-caption-checked': ['album-public', 'teaser-scheduled'],
	'channel-ended': ['channel-on-air'],
	'replay-public': ['channel-ended']
} as const satisfies Record<PublishingLaunchStep, readonly PublishingLaunchStep[]>;

export const publishingLaunchRecordRequest = z.strictObject({
	projectId: z.string().min(1).max(120),
	expectedRevision: z.number().int().positive(),
	evidence: publishingLaunchEvidenceSchema
});

export const publishingHandoffRequest = z.strictObject({
	projectId: publishingLaunchRecordRequest.shape.projectId,
	expectedRevision: publishingLaunchRecordRequest.shape.expectedRevision,
	destination: publishingDestinationSchema
});

export function launchEvidenceConflict(
	evidence: PublishingLaunchEvidence,
	saved: readonly RecordedLaunchEvidence[],
	now: string
): string | undefined {
	const current = new Map(saved.map((entry) => [entry.step, entry]));
	const url = new URL(evidence.url);
	const observed = Date.parse(evidence.observedAt);
	if (observed > Date.parse(now)) return 'Record an observation that has already happened.';
	for (const step of publishingLaunchPrerequisites[evidence.step]) {
		const prior = current.get(step);
		if (!prior) return `Record “${publishingLaunchSteps[step].label}” first.`;
		if (observed < Date.parse(prior.observedAt))
			return `The observation must follow “${publishingLaunchSteps[step].label}”.`;
	}
	const same = current.get(evidence.step);
	if (same && evidence.step !== 'teaser-thumbnail-checked')
		return 'This launch check is already recorded. Its original link and time are retained.';
	if (same && (same.url !== evidence.url || observed < Date.parse(same.observedAt)))
		return 'Keep the saved link and use the time of the current check.';
	const aethr = isAethrHost(url);
	const hasPath = (prefix: string) =>
		url.pathname.startsWith(prefix) &&
		url.pathname.slice(prefix.length).split('/').filter(Boolean).length === 1;
	const teaser = current.get('teaser-scheduled');
	const onAir = current.get('channel-on-air');
	switch (evidence.step) {
		case 'album-staged':
		case 'album-public':
			if (!aethr || !hasPath('/release/')) return 'Use the canonical AethrMusik release link.';
			if (evidence.step === 'album-public' && current.get('album-staged')?.url !== evidence.url)
				return 'Confirm the same album that was staged privately.';
			break;
		case 'teaser-scheduled':
			if (!aethr || !hasPath('/premiere/')) return 'Use the canonical AethrMusik countdown link.';
			if (Date.parse(evidence.scheduledAt) <= observed)
				return 'Use the future countdown time that was displayed when you checked.';
			break;
		case 'teaser-thumbnail-checked':
		case 'teaser-caption-checked':
			if (teaser?.url !== evidence.url) return 'Check the same teaser countdown link.';
			if (
				evidence.step === 'teaser-caption-checked' &&
				current.get('album-public')?.url !== evidence.albumUrl
			)
				return 'Record the working album link that is actually in the caption.';
			break;
		case 'channel-on-air':
			if (aethr) return 'Use the broadcaster’s channel link for the original screening.';
			if (teaser?.step === 'teaser-scheduled' && observed < Date.parse(teaser.scheduledAt))
				return 'Confirm playout at or after the scheduled premiere.';
			break;
		case 'channel-ended':
			if (onAir?.url !== evidence.url) return 'Check the same channel that played the set.';
			break;
		case 'replay-public':
			if (!aethr || !aethrVideoWatch(url))
				return 'Use a regular AethrMusik video link for the replay.';
			if (onAir?.step !== 'channel-on-air' || evidence.programSha256 !== onAir.programSha256)
				return 'The replay must use the same film master as the channel screening.';
			break;
	}
}
