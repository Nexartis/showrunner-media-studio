// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type {
	ShowrunnerContentItem,
	ShowrunnerTeamMember,
	ShowrunnerDownloadQueueItem
} from './contracts';

/**
 * Preview fixtures only. These records are never custody or QC evidence: the
 * workspace banner labels them as preview data, and nothing here is measured.
 *
 * Preview URLs must be GET-served by the range-capable stream route; the intake
 * upload route is POST-only and would answer 405 to a <video> element.
 */
const PREVIEW_STREAM_ROUTE = '/api/compilation/stream';

function previewStreamUrl(sourceFilePath: string): string {
	return `${PREVIEW_STREAM_ROUTE}?path=${encodeURIComponent(sourceFilePath)}`;
}

export const INITIAL_TEAM_MEMBERS: ShowrunnerTeamMember[] = [
	{
		id: 'tm-1',
		name: 'Alex Vance',
		email: 'alex.vance@musicvideoshow.ai',
		role: 'showrunner',
		assignedCount: 4,
		status: 'active'
	},
	{
		id: 'tm-2',
		name: 'Elena Rostova',
		email: 'elena.rostova@musicvideoshow.ai',
		role: 'director',
		assignedCount: 6,
		status: 'active'
	},
	{
		id: 'tm-3',
		name: 'Marcus Brody',
		email: 'marcus.brody@musicvideoshow.ai',
		role: 'editor',
		assignedCount: 2,
		status: 'active'
	},
	{
		id: 'tm-4',
		name: 'Kaito Tanaka',
		email: 'kaito.tanaka@musicvideoshow.ai',
		role: 'curator',
		assignedCount: 5,
		status: 'away'
	}
];

export const INITIAL_SHOWRUNNER_CONTENT: ShowrunnerContentItem[] = [
	{
		contentDid: 'did:webvh:scid001zarthion:prod.ocmeregistry.com:content:the-explorer-of-zarthion',
		mediaDid: 'did:webvh:scid001zarthion:prod.ocmeregistry.com:media:the-explorer-of-zarthion',
		title: 'The Explorer Of Zarthion',
		creatorName: 'Paradox',
		creatorEmail: 'paradox@fadedrealitys.art',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:paradox',
		durationSeconds: 184,
		genre: 'Cyberpunk / Synthwave',
		format: 'music_video',
		status: 'approved',
		assignedTo: 'tm-1',
		thumbnailUrl: '/assets/ai-logo-coral.png',
		previewUrl: previewStreamUrl(
			'.media-studio/intake/variations/variation-1-exact-match-zarthion.mp4'
		),
		sourceFilePath: '.media-studio/intake/variations/variation-1-exact-match-zarthion.mp4',
		splitSheet: {
			allocations: [
				{
					creatorEmail: 'paradox@fadedrealitys.art',
					creatorName: 'Paradox',
					creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:paradox',
					percentage: 75,
					role: 'primary'
				},
				{
					creatorEmail: 'director@fadedrealitys.art',
					creatorName: 'Faded Reality Visuals',
					creatorDid: null,
					percentage: 25,
					role: 'collaborator'
				}
			]
		},
		createdAt: '2026-09-17T02:15:00.000Z'
	},
	{
		contentDid: 'did:webvh:scid002drippy:prod.ocmeregistry.com:content:drippy',
		mediaDid: 'did:webvh:scid002drippy:prod.ocmeregistry.com:media:drippy',
		title: 'Drippy',
		creatorName: 'NahPlaya',
		creatorEmail: 'contact@nahplaya.xyz',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
		durationSeconds: 142,
		genre: 'Hip-Hop / Bass',
		format: 'music_video',
		status: 'approved',
		assignedTo: 'tm-2',
		thumbnailUrl: '/assets/ai-logo-coral.png',
		previewUrl: previewStreamUrl(
			'.media-studio/intake/variations/variation-2-clarity-two-tone-drippy.mp4'
		),
		sourceFilePath: '.media-studio/intake/variations/variation-2-clarity-two-tone-drippy.mp4',
		splitSheet: {
			allocations: [
				{
					creatorEmail: 'contact@nahplaya.xyz',
					creatorName: 'NahPlaya',
					creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:nahplaya',
					percentage: 100,
					role: 'primary'
				}
			]
		},
		createdAt: '2026-09-17T03:30:00.000Z'
	},
	{
		contentDid:
			'did:webvh:scid003saints:prod.ocmeregistry.com:content:i-dont-know-if-im-coming-or-going',
		mediaDid:
			'did:webvh:scid003saints:prod.ocmeregistry.com:media:i-dont-know-if-im-coming-or-going',
		title: "I Don't Know If I'm Coming Or Going",
		creatorName: 'Saints Of The Sage',
		creatorEmail: 'sage@saintsofthesage.band',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
		durationSeconds: 210,
		genre: 'Indie Rock / Cinematic',
		format: 'music_video',
		status: 'pending_review',
		assignedTo: 'tm-3',
		thumbnailUrl: '/assets/ai-logo-coral.png',
		previewUrl: previewStreamUrl(
			'.media-studio/intake/variations/variation-3-soft-vignette-saints.mp4'
		),
		sourceFilePath: '.media-studio/intake/variations/variation-3-soft-vignette-saints.mp4',
		splitSheet: {
			allocations: [
				{
					creatorEmail: 'allthesaints@neoncross.audio',
					creatorName: 'All The Saints',
					creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:allthesaints',
					percentage: 90,
					role: 'primary'
				},
				{
					creatorEmail: 'producer@neoncross.audio',
					creatorName: 'Neon Cross Mastering',
					creatorDid: null,
					percentage: 10,
					role: 'collaborator'
				}
			]
		},
		createdAt: '2026-09-17T03:50:00.000Z'
	},
	{
		contentDid: 'did:webvh:scid004horizon:prod.ocmeregistry.com:content:horizon',
		mediaDid: 'did:webvh:scid004horizon:prod.ocmeregistry.com:media:horizon',
		title: 'Neon Horizon',
		creatorName: 'MindAltMusic',
		creatorEmail: 'connect@mindaltmusic.com',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:mindaltmusic',
		durationSeconds: 165,
		genre: 'Synthpop / Ambient',
		format: 'music_video',
		status: 'approved',
		assignedTo: 'tm-2',
		thumbnailUrl: '/assets/ai-logo-coral.png',
		previewUrl: previewStreamUrl(
			'.media-studio/intake/variations/variation-4-studio-metadata-horizon.mp4'
		),
		sourceFilePath: '.media-studio/intake/variations/variation-4-studio-metadata-horizon.mp4',
		splitSheet: {
			allocations: [
				{
					creatorEmail: 'connect@mindaltmusic.com',
					creatorName: 'MindAltMusic',
					creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:mindaltmusic',
					percentage: 100,
					role: 'primary'
				}
			]
		},
		createdAt: '2026-09-17T04:45:00.000Z'
	},
	{
		contentDid: 'did:webvh:scid005revolting:prod.ocmeregistry.com:content:revolting',
		mediaDid: 'did:webvh:scid005revolting:prod.ocmeregistry.com:media:revolting',
		title: 'Revolting',
		creatorName: 'SpartanAIart',
		creatorEmail: 'spartan@aiartcollective.net',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:spartanaiart',
		durationSeconds: 198,
		genre: 'Industrial / Metal',
		format: 'music_video',
		status: 'pending_review',
		assignedTo: null,
		thumbnailUrl: '/assets/ai-logo-coral.png',
		previewUrl: previewStreamUrl(
			'.media-studio/intake/variations/variation-5-broadcast-dynamic-revolting.mp4'
		),
		sourceFilePath: '.media-studio/intake/variations/variation-5-broadcast-dynamic-revolting.mp4',
		splitSheet: {
			allocations: [
				{
					creatorEmail: 'spartan@aiartcollective.net',
					creatorName: 'SpartanAIart',
					creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:spartanaiart',
					percentage: 80,
					role: 'primary'
				},
				{
					creatorEmail: 'audio@aiartcollective.net',
					creatorName: 'Synthetic Beatsmith',
					creatorDid: null,
					percentage: 20,
					role: 'collaborator'
				}
			]
		},
		createdAt: '2026-09-17T05:05:00.000Z'
	}
];

export const INITIAL_DOWNLOAD_QUEUE: ShowrunnerDownloadQueueItem[] = [
	{
		id: 'dl-1',
		contentDid: 'did:webvh:scid001zarthion:prod.ocmeregistry.com:content:the-explorer-of-zarthion',
		mediaDid: 'did:webvh:scid001zarthion:prod.ocmeregistry.com:media:the-explorer-of-zarthion',
		title: 'The Explorer Of Zarthion',
		creatorName: 'Paradox',
		kind: 'original',
		status: 'pending',
		progressPercent: 0
	},
	{
		id: 'dl-2',
		contentDid: 'did:webvh:scid002drippy:prod.ocmeregistry.com:content:drippy',
		mediaDid: 'did:webvh:scid002drippy:prod.ocmeregistry.com:media:drippy',
		title: 'Drippy',
		creatorName: 'NahPlaya',
		kind: 'branded',
		status: 'pending',
		progressPercent: 0
	}
];
