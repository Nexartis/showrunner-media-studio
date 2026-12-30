// SPDX-License-Identifier: MIT
import type { SignalResearchInput } from '../../src/lib/server/private-show-research';

const ids = [
	'QmNLei78zWmzUdbeRB3CiUfAizWUrbeeZh5K1rhAQKCh51',
	'QmNQa1FSTXNHmrjjfgUW3Px3Vkke4oKiFWdigWkYSux2Pi',
	'QmNUVJPjvXxb55spvBuoNKEvGWzoGzzmwLC8MAovVWhMiR',
	'QmNYQbY3PYYtNK1vAhM6hEXo3HExVCfqd9kY1psJY7Sh38',
	'QmNcKtgLrZ9BfYA1RCnQ29pfp3V7hQLuJyJwgUvgaiC2Mq',
	'QmNgFBpeKZjUxmJ6fiDhM57YaojGuc1xznsMM8z4dJwMgY',
	'QmNkAUxwnaKnFzSBvDezfzQRMZyS7oh2gcRm1o3Sfugh1F',
	'QmNp5n7FFav5ZDaHAj6HzuhJ8LDbL1N6NRzAgT6piWS2Kx',
	'QmNt15FYibWNrSiNREXbKpzAu6TkYD3A4FYaM7ACm7BMef',
	'QmNwvNPrBc6g9frTfjxtekH3frhukQiDk56z1mDaohvgyN'
];

export function researchExample() {
	const did = (id: number, path: string) =>
		'did:webvh:' + ids[id] + ':dev.ocmeregistry.com:' + path;
	const a = { contentDid: did(6, 'content:work-a'), mediaDid: did(7, 'media:work-a') };
	const b = { contentDid: did(8, 'content:work-b'), mediaDid: did(9, 'media:work-b') };
	const frozenLineup = [a, b, a].map((work, position) => ({
		...work,
		position,
		durationSeconds: 23
	}));
	const binding = {
		plane: 'dev' as const,
		sourceSiteDid: did(0, 'showrunner:source:site:one'),
		showrunnerDid: did(1, 'showrunner:source'),
		playlistDid: did(2, 'playlist:show'),
		contentRevision: 'sha256:' + 'a'.repeat(64),
		showWheelContentRevision: 'sha256:' + 'a'.repeat(64),
		planDigest: 'b'.repeat(64),
		correctionsRevision: 2,
		masterSha256: 'c'.repeat(64),
		channelId: 'channel-1',
		// Test-only recipient identity. The Registry has no approved recipient site grammar yet.
		destinationSiteDid: did(3, 'synthetic-recipient:main'),
		broadcasterDid: did(4, 'broadcaster:channel'),
		deploymentId: 'deployment-1',
		ownershipEpoch: 1,
		broadcastDid: did(5, 'broadcast:' + '5'.repeat(32)),
		itemOrder: 1,
		hlsPlaylistId: 'physical',
		hlsKey: 'HLS/original/physical/jobs/job-1/master.m3u8',
		packageSha256: 'd'.repeat(64),
		frozenLineup
	};
	const release = {
		recordId: '9a362c96-b9de-4be0-b18f-4afe572b7211',
		grantId: '9a362c96-b9de-4be0-b18f-4afe572b7212',
		previousRevision: 1,
		revision: 2,
		reviewedAt: '2026-12-29T00:00:00.000Z'
	};
	const claimRef = '9a362c96-b9de-4be0-b18f-4afe572b7213';
	const sourceRef = '9a362c96-b9de-4be0-b18f-4afe572b7214';
	const claimText = 'The closing work uses a prepared piano.';
	const citation = {
		sourceRef,
		label: 'Programme notes',
		sourceTier: 1 as const,
		accessedAt: '2026-12-28T10:20:30.000Z'
	};
	const expected = {
		contractVersion: 'private-show-research/v1',
		scope: 'operators_only',
		binding,
		release,
		claims: [
			{
				claimRef,
				position: 2,
				text: claimText,
				verified: true,
				confidence: 'verified',
				evidence: [citation]
			}
		]
	};
	const allow = <T>(value: T) => ({ transfer: 'operators_only' as const, value });
	const authority = {
		plane: 'dev' as const,
		confirmed: true as const,
		validateDestinationSite: (recipient: { destinationSiteDid: string }) =>
			recipient.destinationSiteDid === did(3, 'synthetic-recipient:main'),
		current: structuredClone(binding),
		grant: {
			active: true as const,
			binding: structuredClone(binding),
			release: structuredClone(release),
			claims: [
				{
					claimRef: allow(claimRef),
					position: allow(2),
					text: allow(claimText),
					verified: allow(true as const),
					confidence: allow('verified' as const),
					evidence: [
						{
							sourceRef: allow(sourceRef),
							label: allow(citation.label),
							sourceTier: allow(citation.sourceTier),
							accessedAt: allow(citation.accessedAt)
						}
					]
				}
			]
		}
	};

	const article = {
		id: 'article-1',
		taskId: 'task-1',
		revision: 3,
		status: 'approved' as const,
		approvedAt: '2026-12-28T18:00:00.000Z',
		body: 'LOCAL-CANARY-draft'
	};
	const link = { issueNumber: 4, compId: 'comp-1', publishedBundlePath: 'LOCAL-CANARY-bundle' };
	const record = {
		id: 'clm_one',
		docSlug: 'dossier-1',
		claimText,
		confidence: 'verified',
		verified: true,
		sources: [
			{
				id: 'src_one',
				url: 'https://internal.invalid/?id=LOCAL-CANARY',
				domain: 'internal.invalid',
				label: citation.label,
				sourceTier: citation.sourceTier,
				accessedAt: citation.accessedAt
			}
		]
	};
	const catalog = {
		items: [
			{ id: 'a', sha256: '1'.repeat(64), ...a },
			{ id: 'b', sha256: '2'.repeat(64), contentDid: a.contentDid }
		]
	};
	const corrections = { revision: 2, entries: { b: { sha256: '2'.repeat(64), ...b } } };
	const input: SignalResearchInput = {
		link,
		tasks: [
			{
				id: 'task-1',
				issueNumber: 4,
				sourceDocSlug: 'dossier-1',
				currentArticleId: 'article-1',
				article
			}
		],
		claims: [
			{
				record,
				classification: 'operators_only',
				sourceClassifications: new Map([['src_one', 'operators_only']])
			},
			{
				record: { ...record, id: 'clm_two', claimText: 'LOCAL-CANARY-claim' },
				classification: 'local_only',
				sourceClassifications: new Map()
			}
		],
		compiler: {
			compId: 'comp-1',
			masterSha256: binding.masterSha256,
			catalog,
			corrections,
			plan: {
				fps: 30,
				digest: binding.planDigest,
				premiereClipIds: [],
				segments: [
					{ id: 'a', kind: 'clip', startFrame: 0, frameCount: 688 },
					{ id: 'station', kind: 'bumper', startFrame: 688, frameCount: 32 },
					{ id: 'b', kind: 'clip', startFrame: 720, frameCount: 688 },
					{ id: 'a', kind: 'clip', startFrame: 1408, frameCount: 688, sourceStartFrame: 30 }
				]
			}
		},
		review: {
			compId: 'comp-1',
			issueNumber: 4,
			grantId: release.grantId,
			cues: frozenLineup.map((row, i) => ({
				...row,
				cueId: i === 1 ? 'b' : 'a',
				segmentIndex: [0, 2, 3][i]!,
				programmeOrder: i + 1,
				order: i + 1,
				startFrame: [0, 720, 1408][i]!,
				frameCount: 688,
				sourceStartFrame: i === 2 ? 30 : null
			})),
			selection: [
				{
					taskId: 'task-1',
					articleId: 'article-1',
					articleRevision: 3,
					claimId: 'clm_one',
					claimRef,
					segmentIndex: 3,
					sources: [{ sourceId: 'src_one', sourceRef }]
				}
			]
		}
	};
	return { input, authority, expected };
}
