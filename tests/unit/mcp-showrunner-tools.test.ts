// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import {
	computeCompilationSplitSheet,
	mintCompilationDidDocuments
} from '../../src/lib/showrunner/contracts.ts';

const sourceSha = 'b'.repeat(40);
const showrunnerIdentity = {
	actorId: 'sentinel:showrunner-operator',
	email: 'operator@musicvideoshow.ai',
	did: 'did:webvh:dev.ocmeregistry.com:showrunner:aimvs',
	tenantRef: 'tenant-prime',
	displayName: 'AIMVS Showrunner',
	verification: {
		source: 'ocme-showrunner-membership' as const,
		bindingId: 'ocme-membership:aimvs:showrunner-operator',
		verifiedAt: '2026-10-02T00:00:00.000Z'
	}
};

function verifiedCreator(creatorDid: string, creatorEmail: string) {
	return {
		status: 'verified' as const,
		source: 'ocme-registry-binding' as const,
		bindingId: `ocme-creator:${creatorDid}`,
		subjectDid: creatorDid,
		email: creatorEmail,
		verifiedAt: '2026-10-02T00:00:00.000Z'
	};
}

function createTestHarness(showrunnerContent?: Parameters<typeof createMediaStudioMcpApplication>[0]['showrunnerContent']) {
	const mockStore = {
		getProject(id: string) {
			if (id === 'proj-showrunner') {
				return { id: 'proj-showrunner', tenantRef: 'tenant-prime', name: 'Showrunner Special' };
			}
			return null;
		},
		createProjectIdempotently() {
			return {
				project: { id: 'proj-showrunner', tenantRef: 'tenant-prime', name: 'Showrunner Special' },
				created: true
			};
		},
		getJob() {
			return null;
		},
		async custodyLocalSourceMedia() {
			return {
				sourceSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
				sourceByteLength: 1024,
				sourceMediaType: 'video/mp4',
				sourceFileName: 'clip.mp4'
			};
		}
	} as any;

	const mockRenderPort = {
		async render(plan: any) {
			return {
				artifactUri: `file:///tmp/artifacts/${plan.compilationId}/compilation.mp4`,
				byteLength: 48_000_000,
				sha256: 'fedcba0987654321fedcba0987654321fedcba0987654321fedcba0987654321'
			};
		}
	};

	const app = createMediaStudioMcpApplication({
		store: mockStore,
		sourceSha,
		tenantRef: 'tenant-prime',
		showrunnerIdentity,
		showrunnerContent,
		renderPort: mockRenderPort,
		now: () => '2026-09-17T06:00:00.000Z'
	});

	const server = createMediaStudioMcpServer({ application: app, sourceSha });
	return { app, server };
}

describe('Showrunner MCP Tools & Split Sheet Engine', () => {
	it('pure split sheet calculation guarantees 100% sum and W3C DID documents', () => {
		const segments = [
			{
				creatorDid: 'did:webvh:123:creator:alice',
				creatorEmail: 'alice@example.test',
				creatorIdentityEvidence: verifiedCreator(
					'did:webvh:123:creator:alice',
					'alice@example.test'
				),
				durationSeconds: 60,
				creatorName: 'Alice'
			},
			{
				creatorDid: 'did:webvh:456:creator:bob',
				creatorEmail: 'bob@example.test',
				creatorIdentityEvidence: verifiedCreator('did:webvh:456:creator:bob', 'bob@example.test'),
				durationSeconds: 40,
				creatorName: 'Bob'
			}
		];

		const proRata = computeCompilationSplitSheet(segments, {
			showrunnerIdentity,
			showrunnerFeePercent: 10,
			mode: 'pro-rata'
		});
		expect(proRata.isBalanced).toBe(true);
		expect(proRata.totalPercentage).toBe(100);
		expect(proRata.allocations.length).toBe(3); // Showrunner + Alice + Bob
		expect(proRata.allocations[0].percentage).toBe(10);
		expect(proRata.allocations[0].role).toBe('primary');

		const didDocs = mintCompilationDidDocuments('comp-1234', 'Neon Prime Compilation');
		expect(didDocs.status).toBe('registry_did_unresolved');
		expect(didDocs.code).toBe('registry_did_unresolved');
		expect(JSON.stringify(didDocs)).not.toContain('did:webvh:');

		// Edge case: durations that previously caused rounding overflow > 100%
		const oddSegments = [
			{
				creatorDid: 'did:webvh:1:creator:c1',
				creatorEmail: 'c1@example.test',
				creatorIdentityEvidence: verifiedCreator('did:webvh:1:creator:c1', 'c1@example.test'),
				durationSeconds: 68.6,
				creatorName: 'C1'
			},
			{
				creatorDid: 'did:webvh:2:creator:c2',
				creatorEmail: 'c2@example.test',
				creatorIdentityEvidence: verifiedCreator('did:webvh:2:creator:c2', 'c2@example.test'),
				durationSeconds: 26.3,
				creatorName: 'C2'
			},
			{
				creatorDid: 'did:webvh:3:creator:c3',
				creatorEmail: 'c3@example.test',
				creatorIdentityEvidence: verifiedCreator('did:webvh:3:creator:c3', 'c3@example.test'),
				durationSeconds: 0.8,
				creatorName: 'C3'
			}
		];
		const oddResult = computeCompilationSplitSheet(oddSegments, {
			showrunnerIdentity,
			showrunnerFeePercent: 10,
			mode: 'pro-rata'
		});
		expect(oddResult.isBalanced).toBe(true);
		expect(oddResult.totalPercentage).toBe(100);

		// Edge case: 20 clips equal distribution
		const twentyClips = Array.from({ length: 20 }, (_, i) => ({
			creatorDid: `did:webvh:${i}:creator:c${i}`,
			creatorEmail: `c${i}@example.test`,
			creatorIdentityEvidence: verifiedCreator(
				`did:webvh:${i}:creator:c${i}`,
				`c${i}@example.test`
			),
			durationSeconds: 10,
			creatorName: `Creator ${i}`
		}));
		const twentyResult = computeCompilationSplitSheet(twentyClips, {
			showrunnerIdentity,
			showrunnerFeePercent: 10,
			mode: 'equal'
		});
		expect(twentyResult.isBalanced).toBe(true);
		expect(twentyResult.totalPercentage).toBe(100);

		const didA = mintCompilationDidDocuments('media-compilation-aaa', 'Alpha', {
			sha256: 'abc',
			registryDomain: 'prod.ocmeregistry.com'
		});
		const didB = mintCompilationDidDocuments('media-compilation-bbb', 'Beta');
		expect(didA).toEqual(didB);
		expect(JSON.stringify(didA)).not.toContain('prod.ocmeregistry.com');
	});

	it('refuses missing or conflicting split-sheet identities without fabricating fallbacks', () => {
		const segment = {
			creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:alice',
			creatorEmail: 'alice@example.test',
			creatorIdentityEvidence: verifiedCreator(
				'did:webvh:dev.ocmeregistry.com:creator:alice',
				'alice@example.test'
			),
			durationSeconds: 60,
			creatorName: 'Alice'
		};
		expect(() => computeCompilationSplitSheet([segment])).toThrow(
			'An authoritative OCME Showrunner membership binding is required'
		);
		expect(() =>
			computeCompilationSplitSheet(
				[segment, { ...segment, creatorEmail: 'other@example.test', durationSeconds: 30 }],
				{ showrunnerIdentity }
			)
		).toThrow('Creator identity evidence does not match');
		expect(() =>
			computeCompilationSplitSheet([{ creatorDid: segment.creatorDid, durationSeconds: 60 }], {
				showrunnerIdentity
			})
		).toThrow('Creator email is required');
		expect(() =>
			computeCompilationSplitSheet(
				[
					{
						creatorDid: segment.creatorDid,
						creatorEmail: segment.creatorEmail,
						durationSeconds: 60,
						creatorName: 'Typed-only creator'
					}
				],
				{ showrunnerIdentity }
			)
		).toThrow('Authoritative OCME creator identity evidence is required');
	});

	it('invokes showrunner_content_list, showrunner_team_manage, and showrunner_download_batch over MCP transport', async () => {
		const { server } = createTestHarness();
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

		const client = new Client(
			{ name: 'showrunner-test-client', version: '1.0.0' },
			{ capabilities: {} }
		);

		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		// 1. Content list
		const listRes = CallToolResultSchema.parse(
			await client.callTool({
				name: 'showrunner_content_list',
				arguments: { status: 'all', limit: 10 }
			})
		);
		expect(listRes.isError).toBeFalsy();
		const listData = JSON.parse(
			listRes.content[0].type === 'text' ? listRes.content[0].text : '{}'
		);
		expect(listData.ok).toBe(true);
		expect(listData.items.length).toBeGreaterThan(0);
		expect(listData.items[0]).toHaveProperty('contentDid');
		expect(listData.items[0]).toHaveProperty('splitSheet');

		// 2. Download batch
		const dlRes = CallToolResultSchema.parse(
			await client.callTool({
				name: 'showrunner_download_batch',
				arguments: {
					idempotencyKey: 'dl-batch-test-1',
					correlationId: 'corr-dl-1',
					contentDids: [listData.items[0].contentDid],
					kind: 'original'
				}
			})
		);
		expect(dlRes.isError).toBeFalsy();
		const dlData = JSON.parse(dlRes.content[0].type === 'text' ? dlRes.content[0].text : '{}');
		expect(dlData.ok).toBe(true);
		expect(dlData.items.length).toBe(1);
		expect(dlData.receiptId).toContain('media-receipt-');

		// 3. Team management - Auto-distribute
		const teamRes = CallToolResultSchema.parse(
			await client.callTool({
				name: 'showrunner_team_manage',
				arguments: {
					idempotencyKey: 'team-dist-1',
					correlationId: 'corr-team-1',
					action: 'auto_distribute'
				}
			})
		);
		expect(teamRes.isError).toBeFalsy();
		const teamData = JSON.parse(
			teamRes.content[0].type === 'text' ? teamRes.content[0].text : '{}'
		);
		expect(teamData.ok).toBe(true);
		expect(teamData.action).toBe('auto_distributed');

		// 4. Split sheet compute
		const splitRes = CallToolResultSchema.parse(
			await client.callTool({
				name: 'showrunner_splitsheet_compute',
				arguments: {
					compilationTitle: 'Showrunner Midnight Showcase',
					showrunnerFeePercent: 15,
					mode: 'pro-rata',
					segments: [
						{
							creatorDid: 'did:webvh:1:creator:one',
							creatorEmail: 'one@example.test',
							durationSeconds: 120,
							creatorName: 'Artist One'
						},
						{
							creatorDid: 'did:webvh:2:creator:two',
							creatorEmail: 'two@example.test',
							durationSeconds: 60,
							creatorName: 'Artist Two'
						}
					]
				}
			})
		);
		expect(splitRes.isError).toBe(true);
		const splitData = JSON.parse(
			splitRes.content[0].type === 'text' ? splitRes.content[0].text : '{}'
		);
		expect(splitData).toMatchObject({
			ok: false,
			error: { code: 'creator_identity_unverified', retryable: false }
		});

		// 5. 1-Click Package
		const oneClickRes = CallToolResultSchema.parse(
			await client.callTool({
				name: 'showrunner_one_click_package',
				arguments: {
					idempotencyKey: 'one-click-pkg-1',
					correlationId: 'corr-one-click-1',
					projectId: 'proj-showrunner',
					title: '1-Click Midnight Master',
					smartMixMode: 'broadcast-prime',
					encoder: 'software-h264',
					loudnessNormalize: true,
					stationBugEnabled: true
				}
			})
		);
		expect(oneClickRes.isError).toBe(true);
		const oneClickData = JSON.parse(
			oneClickRes.content[0].type === 'text' ? oneClickRes.content[0].text : '{}'
		);
		expect(oneClickData).toMatchObject({
			ok: false,
			error: { code: 'creator_identity_unverified', retryable: false }
		});

		await client.close();
	});
});

it('preserves fractional joint creator shares and locks an incomplete or unrelated source sheet', () => {
	const splitSheetId = 'did:web:sheet.test';
	const allocations = [83.33, 16.67].map((percentage, index) => {
		const creatorDid = 'did:webvh:' + index + ':creator:artist' + index;
		const creatorEmail = 'artist' + index + '@example.test';
		return { creatorDid, creatorEmail, percentage, role: 'collaborator' as const,
			creatorIdentityEvidence: { ...verifiedCreator(creatorDid, creatorEmail), bindingId: splitSheetId } };
	});
	const row = { durationSeconds: 90, splitSheetId, splitSheet: { allocations } };
	const options = { showrunnerIdentity, showrunnerFeePercent: 0 };
	const result = computeCompilationSplitSheet([row], options);
	expect(result.allocations.map((a) => a.percentage)).toEqual([83.33, 16.67]);
	expect(result.isBalanced).toBe(true);
	const combined = computeCompilationSplitSheet([row, { ...allocations[1], durationSeconds: 90 }], options);
	expect(combined.allocations.map((a) => Math.round(a.percentage * 100)).reduce((a, b) => a + b)).toBe(10000);
	expect(combined.allocations[0].percentage).toBeCloseTo(41.665, 1);
	for (const wrong of [{ splitSheet: undefined }, { splitSheetId: 'did:web:other.test' },
		{ splitSheet: { allocations: allocations.slice(0, 1) } }]) {
		expect(() => computeCompilationSplitSheet([{ ...row, ...wrong }], options)).toThrow(/complete Registry split/);
	}
});

it('resolves MCP segment credits from a host-approved content DID without trusting caller identity', async () => {
	const splitSheetId = 'did:web:sheet.example.test';
	const contentDid = 'did:web:work.example.test';
	const allocations = [75, 25].map((percentage, index) => {
		const creatorDid = 'did:web:guest' + index + '.test';
		const creatorEmail = 'guest' + index + '@example.test';
		return { creatorDid, creatorEmail, percentage, role: 'collaborator' as const,
			creatorIdentityEvidence: { ...verifiedCreator(creatorDid, creatorEmail), bindingId: splitSheetId } };
	});
	const { server } = createTestHarness([{
		contentDid, splitSheetId, splitSheet: { allocations }, mediaDid: 'did:web:media.test',
		creatorName: 'Guest', creatorDid: allocations[0].creatorDid, creatorEmail: allocations[0].creatorEmail,
		title: 'Joint video', durationSeconds: 90, genre: 'Pop', format: 'music_video',
		status: 'approved', createdAt: '2026-12-01T00:00:00Z'
	}]);
	const client = new Client({ name: 'split-wire', version: '1' });
	const [a, b] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(b), client.connect(a)]);
	try {
		const request = async (fields: Record<string, unknown>) => CallToolResultSchema.parse(await client.callTool({
			name: 'showrunner_splitsheet_compute',
			arguments: { showrunnerFeePercent: 0, segments: [{ contentDid, durationSeconds: 50, ...fields }] }
		}));
		const result = await request({});
		expect(result.isError).toBeFalsy();
		const data = JSON.parse(result.content[0].type === 'text' ? result.content[0].text : '{}');
		expect(data.splitSheet.allocations).toMatchObject([{ percentage: 75 }, { percentage: 25 }]);
		expect((await request({ creatorEmail: 'other@example.test' })).isError).toBe(true);
		expect((await request({ contentDid: 'did:web:missing.test' })).isError).toBe(true);
	} finally {
		await client.close();
		await server.close();
	}
});
