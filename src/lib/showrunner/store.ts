// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type {
	ShowrunnerContentItem,
	ShowrunnerTeamMember,
	ShowrunnerDownloadQueueItem
} from './contracts';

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
		thumbnailUrl: '/static/assets/ai-logo-coral.png',
		previewUrl: '/api/local/intake/source/stream?path=variations/variation-1-exact-match-zarthion.mp4',
		sourceFilePath: '../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-1-exact-match-zarthion.mp4',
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
		thumbnailUrl: '/static/assets/ai-logo-coral.png',
		previewUrl: '/api/local/intake/source/stream?path=variations/variation-2-clarity-two-tone-drippy.mp4',
		sourceFilePath: '../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-2-clarity-two-tone-drippy.mp4',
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
		contentDid: 'did:webvh:scid003saints:prod.ocmeregistry.com:content:i-dont-know-if-im-coming-or-going',
		mediaDid: 'did:webvh:scid003saints:prod.ocmeregistry.com:media:i-dont-know-if-im-coming-or-going',
		title: "I Don't Know If I'm Coming Or Going",
		creatorName: 'Saints Of The Sage',
		creatorEmail: 'sage@saintsofthesage.band',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
		durationSeconds: 210,
		genre: 'Indie Rock / Cinematic',
		format: 'music_video',
		status: 'pending_review',
		assignedTo: 'tm-3',
		thumbnailUrl: '/static/assets/ai-logo-coral.png',
		previewUrl: '/api/local/intake/source/stream?path=variations/variation-3-soft-vignette-saints.mp4',
		sourceFilePath: '../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-3-soft-vignette-saints.mp4',
		splitSheet: {
			allocations: [
				{
					creatorEmail: 'sage@saintsofthesage.band',
					creatorName: 'Saints Of The Sage',
					creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:saints-of-the-sage',
					percentage: 60,
					role: 'primary'
				},
				{
					creatorEmail: 'animator@saintsofthesage.band',
					creatorName: 'Sage Art Studio',
					creatorDid: null,
					percentage: 40,
					role: 'collaborator'
				}
			]
		},
		createdAt: '2026-09-17T04:10:00.000Z'
	},
	{
		contentDid: 'did:webvh:scid004horizon:prod.ocmeregistry.com:content:horizon-unwritten',
		mediaDid: 'did:webvh:scid004horizon:prod.ocmeregistry.com:media:horizon-unwritten',
		title: 'Horizon Unwritten',
		creatorName: 'MindAltMusic',
		creatorEmail: 'connect@mindaltmusic.com',
		creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:mindaltmusic',
		durationSeconds: 165,
		genre: 'Electronic / Ambient',
		format: 'music_video',
		status: 'approved',
		assignedTo: 'tm-1',
		thumbnailUrl: '/static/assets/ai-logo-coral.png',
		previewUrl: '/api/local/intake/source/stream?path=variations/variation-4-studio-metadata-horizon.mp4',
		sourceFilePath: '../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-4-studio-metadata-horizon.mp4',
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
		thumbnailUrl: '/static/assets/ai-logo-coral.png',
		previewUrl: '/api/local/intake/source/stream?path=variations/variation-5-broadcast-dynamic-revolting.mp4',
		sourceFilePath: '../_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-5-broadcast-dynamic-revolting.mp4',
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
		status: 'completed',
		progressPercent: 100,
		localPath: '/Users/aimvc-base-station/NEXARTIS/AIMVC-BaseStation/_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-1-exact-match-zarthion.mp4',
		byteLength: 28419200,
		sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
	},
	{
		id: 'dl-2',
		contentDid: 'did:webvh:scid002drippy:prod.ocmeregistry.com:content:drippy',
		mediaDid: 'did:webvh:scid002drippy:prod.ocmeregistry.com:media:drippy',
		title: 'Drippy',
		creatorName: 'NahPlaya',
		kind: 'branded',
		status: 'completed',
		progressPercent: 100,
		localPath: '/Users/aimvc-base-station/NEXARTIS/AIMVC-BaseStation/_WORKSPACE-DOCS/aimvs-test-run-20260917/variations/variation-2-clarity-two-tone-drippy.mp4',
		byteLength: 21950400,
		sha256: '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8'
	}
];
