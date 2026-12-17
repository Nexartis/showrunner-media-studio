// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBetterSqliteD1 } from '../../packages/signal-core/src/d1-sqlite';
import {
	captureYouTubePageNative,
	decideEntityMergeProposal,
	discoverViaDirectHandleProbes,
	discoverViaYouTubeSearch,
	enqueueFrontierUrls,
	ensureSignalSchema,
	getEntityKnowledgeCard,
	hybridSearchChunks,
	indexDocumentAndCaptures,
	listOntologyGraph,
	listTopicFrontier,
	probeSignalAdapters,
	projectDossierToOntology,
	rewriteArticleSelection,
	upsertEntity,
	upsertSignalDoc
} from '../../packages/signal-core/src/index';
import { deriveSubmissionResearchContext } from '../../src/lib/server/showrunner-autopilot';

const tempDirs: string[] = [];

function createTestDb() {
	const dir = mkdtempSync(join(tmpdir(), 'signal-onto-test-'));
	tempDirs.push(dir);
	return createBetterSqliteD1(join(dir, 'signal.sqlite'));
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe('SIGNAL 2.0 desktop-native ontology, hybrid vectors, frontier & voice rewrite', () => {
	it('projects dossiers to canonical ontology entities, relationships, knowledge cards & reversible merges', async () => {
		const db = createTestDb();
		await ensureSignalSchema(db);

		await upsertSignalDoc(db, {
			slug: 'creator-nova-synth',
			title: 'Nova Synth',
			category: 'creators',
			sourcePath: 'content/creators/creator-nova-synth.md',
			body: '# Nova Synth\n\nNova Synth produced "Electric Horizon" using Suno and Kling for AI Music Video Show.',
			documentType: 'creator',
			researchStatus: 'verified',
			visibility: 'internal',
			subjectKey: 'nova synth'
		});

		const projected = await projectDossierToOntology(db, {
			docSlug: 'creator-nova-synth',
			subject: 'Nova Synth',
			topicKind: 'creator',
			featuredWork: 'Electric Horizon',
			markdown: 'Nova Synth produced "Electric Horizon" using Suno and Kling.',
			handles: [{ handle: '@novasynth', platform: 'X' }],
			genre: 'Synthwave',
			compId: 'comp-01',
			showTitle: 'Friday Features | ST^TIC I',
			contentDid: 'did:ric:test-123'
		});

		expect(projected.extractedCount).toBeGreaterThanOrEqual(5);
		expect(projected.relationshipsCreated).toBeGreaterThanOrEqual(4);

		const card = await getEntityKnowledgeCard(db, projected.subjectEntity.id);
		expect(card).not.toBeNull();
		expect(card!.entity.primaryHandle).toBe('@novasynth');
		expect(card!.relationships.some((r) => r.relationshipType === 'uses_tool')).toBe(true);
		expect(card!.relationships.some((r) => r.relationshipType === 'created_work')).toBe(true);

		// Create near-duplicate entity with shared handle to trigger merge proposal & test approve + reverse
		await upsertEntity(db, {
			entityType: 'creator',
			canonicalName: 'Nova Synth Music',
			aliases: ['@novasynth']
		});
		await projectDossierToOntology(db, {
			docSlug: 'creator-nova-synth',
			subject: 'Nova Synth',
			topicKind: 'creator',
			markdown: 'Nova Synth uses Suno.',
			handles: [{ handle: '@novasynth', platform: 'X' }]
		});

		const graph = await listOntologyGraph(db);
		expect(graph.proposals.length).toBeGreaterThanOrEqual(1);
		const prop = graph.proposals[0];
		const approved = await decideEntityMergeProposal(db, prop.id, 'approve', 'test-operator');
		expect(approved).toEqual({ ok: true, status: 'approved' });
		const reversed = await decideEntityMergeProposal(db, prop.id, 'reverse', 'test-operator');
		expect(reversed).toEqual({ ok: true, status: 'reversed' });
	});

	it('indexes chunks into packed Float32 vectors + FTS5 and ranks with hybrid RRF offline', async () => {
		const db = createTestDb();
		await ensureSignalSchema(db);

		await upsertSignalDoc(db, {
			slug: 'creator-kael-zero',
			title: 'Kael Zero',
			category: 'creators',
			sourcePath: 'content/creators/creator-kael-zero.md',
			body: '# Kael Zero\n\n## Process\nKael Zero combines analog modular synthesizers with Runway Gen-4 visuals.',
			documentType: 'creator',
			researchStatus: 'verified',
			visibility: 'internal',
			subjectKey: 'kael zero'
		});

		const indexed = await indexDocumentAndCaptures(db, {
			docSlug: 'creator-kael-zero',
			title: 'Kael Zero',
			markdown:
				'# Kael Zero\n\n## Process\nKael Zero combines analog modular synthesizers with Runway Gen-4 visuals.'
		});
		expect(indexed.chunkCount).toBeGreaterThanOrEqual(1);

		const hits = await hybridSearchChunks(db, 'modular synthesizers Runway visuals');
		expect(hits.length).toBeGreaterThanOrEqual(1);
		expect(hits[0].docSlug).toBe('creator-kael-zero');
		expect(hits[0].rrfScore).toBeGreaterThan(0);
	});

	it('scores recursive frontier URLs and tightens SIGNAL prose offline', async () => {
		const db = createTestDb();
		await ensureSignalSchema(db);
		await db
			.prepare(
				`INSERT INTO research_topics (id, subject, subject_normalized, topic_kind, featured_work, status, created_at, updated_at)
				 VALUES ('top_1', 'Echo Drift', 'echo drift', 'creator', 'Midnight Signal', 'open', '2026-12-05T00:00:00Z', '2026-12-05T00:00:00Z')`
			)
			.run();

		const added = await enqueueFrontierUrls(db, {
			topicId: 'top_1',
			subject: 'Echo Drift',
			featuredWork: 'Midnight Signal',
			depth: 2,
			urls: [
				'https://x.com/echodrift',
				'https://youtube.com/@echodrift',
				'https://example.com/privacy-policy',
				'https://127.0.0.1/secret'
			]
		});
		expect(added).toBe(2);
		const frontier = await listTopicFrontier(db, 'top_1');
		expect(frontier.length).toBe(2);
		expect(frontier[0].category).toBe('profile');

		const rewritten = await rewriteArticleSelection(
			{},
			{
				text: 'This is a truly revolutionary game-changer in order to unleash audio.',
				preset: 'remove_hype'
			}
		);
		expect(rewritten.model).toBe('signal-voice-offline');
		expect(rewritten.rewritten.toLowerCase()).not.toContain('game-changer');
		expect(rewritten.rewritten.toLowerCase()).not.toContain('revolutionary');
	});

	it('discovers and captures YouTube creator channels zero-key while rejecting irrelevant hits', async () => {
		const fakeSearchHtml = `<!doctype html><html><script>var ytInitialData = ${JSON.stringify({
			contents: {
				twoColumnSearchResultsRenderer: {
					primaryContents: {
						sectionListRenderer: {
							contents: [
								{
									itemSectionRenderer: {
										contents: [
											{
												channelRenderer: {
													title: { simpleText: 'KiraPalette' },
													navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@KiraPalette' } },
													descriptionSnippet: { runs: [{ text: 'AI music videos & digital art' }] }
												}
											},
											{
												videoRenderer: {
													videoId: 'unrelated1',
													title: { runs: [{ text: 'Owl City - Fireflies (Official Music Video)' }] },
													ownerText: {
														runs: [
															{
																text: 'Owl City',
																navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@OwlCity' } }
															}
														]
													}
												}
											}
										]
									}
								}
							]
						}
					}
				}
			}
		})};</script></html>`;

		const fakeChannelHtml = `<!doctype html><html><script>var ytInitialData = ${JSON.stringify({
			metadata: {
				channelMetadataRenderer: {
					title: 'The Freedom and Prosperity Forum',
					description: 'Constitutional constraints on majorities protect freedom and prosperity.',
					vanityChannelUrl: 'http://www.youtube.com/@FP_n9j',
					keywords: 'freedom prosperity forum'
				}
			},
			contents: {
				twoColumnBrowseResultsRenderer: {
					tabs: [
						{
							tabRenderer: {
								content: {
									richGridRenderer: {
										contents: [
											{
												richItemRenderer: {
													content: {
														videoRenderer: {
															videoId: 'vid001',
															title: { runs: [{ text: '001 FP — Pure Democracy' }] }
														}
													}
												}
											}
										]
									}
								}
							}
						}
					]
				}
			}
		})};</script></html>`;

		const mockFetch = (async (input: string | URL) => {
			const u = String(input);
			if (u.includes('/results?search_query=')) {
				return new Response(fakeSearchHtml, { status: 200, headers: { 'content-type': 'text/html' } });
			}
			if (u.includes('/@JoeGreen-n9j') || u.includes('/@FP_n9j')) {
				return new Response(fakeChannelHtml, { status: 200, headers: { 'content-type': 'text/html' } });
			}
			return new Response('Not Found', { status: 404 });
		}) as unknown as typeof fetch;

		const relevant = await discoverViaYouTubeSearch('KiraPalette', 'TYPHONIC RAGE', '', mockFetch);
		expect(relevant.some((h) => h.url === 'https://www.youtube.com/@KiraPalette')).toBe(true);

		const irrelevant = await discoverViaYouTubeSearch('Jackal', 'Fireflies', '', mockFetch);
		expect(irrelevant.some((h) => h.url.includes('OwlCity'))).toBe(false);

		const subCtx = deriveSubmissionResearchContext({
			artist: 'Joe Green',
			creatorEmail: 'green.n9j@gmail.com',
			description: 'I explain why pure democracy threatens our freedom and our prosperity.',
			genre: 'narrative'
		});
		expect(subCtx.handleHints).toContain('JoeGreen-n9j');
		expect(subCtx.contextText).not.toContain('green.n9j@gmail.com');

		const probed = await discoverViaDirectHandleProbes(
			'Joe Green',
			'001 FP',
			subCtx.handleHints,
			subCtx.contextText,
			mockFetch
		);
		expect(probed).toHaveLength(1);
		expect(probed[0].url).toBe('https://www.youtube.com/@FP_n9j');
		expect(probed[0].snippet).toContain('YT: @FP_n9j');

		const captured = await captureYouTubePageNative('https://www.youtube.com/@FP_n9j', mockFetch);
		expect(captured?.retrievalMethod).toBe('youtube_native');
		expect(captured?.markdown).toContain('YT: @FP_n9j');
		expect(captured?.markdown).toContain('001 FP — Pure Democracy');

		const adapters = await probeSignalAdapters({});
		expect(adapters.find((a) => a.id === 'youtube_native')?.status).toBe('ready');
		expect(adapters.find((a) => a.id === 'jina_search')?.status).toBe('unconfigured');

		// Regression guards against generic brand, reversed token-order, and film-title false positives
		const collisionHtml = `<!doctype html><html><script>var ytInitialData = ${JSON.stringify({
			contents: {
				twoColumnSearchResultsRenderer: {
					primaryContents: {
						sectionListRenderer: {
							contents: [
								{
									itemSectionRenderer: {
										contents: [
											{
												channelRenderer: {
													title: { simpleText: 'STARBURST' },
													navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@starburst' } },
													descriptionSnippet: { runs: [{ text: 'Unexplainably Juicy fruit chew candy' }] }
												}
											},
											{
												channelRenderer: {
													title: { simpleText: 'Train Chaser Elliot' },
													navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@trainchaserelliot' } },
													descriptionSnippet: { runs: [{ text: 'Railfanning trains across America' }] }
												}
											},
											{
												channelRenderer: {
													title: { simpleText: 'TheKrayonKids' },
													navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@TheKrayonKids' } },
													descriptionSnippet: { runs: [{ text: 'Family vlog' }] }
												}
											},
											{
												videoRenderer: {
													videoId: 'kaufman1',
													title: { runs: [{ text: 'Jackals & Fireflies (2023) - Charlie Kaufman' }] },
													ownerText: {
														runs: [
															{
																text: 'Absolute Cinema Archive',
																navigationEndpoint: {
																	browseEndpoint: { canonicalBaseUrl: '/@absolutecinemaforreal' }
																}
															}
														]
													}
												}
											}
										]
									}
								}
							]
						}
					}
				}
			}
		})};</script></html>`;
		const collisionFetch = (async () =>
			new Response(collisionHtml, {
				status: 200,
				headers: { 'content-type': 'text/html' }
			})) as unknown as typeof fetch;

		expect(await discoverViaYouTubeSearch('Starburst', 'Gold in the Tinsel', '', collisionFetch)).toEqual([]);
		expect(await discoverViaYouTubeSearch('Elliot Chaser', 'Bumper - Mr.Microwave', '', collisionFetch)).toEqual([]);
		expect(await discoverViaYouTubeSearch('Kid Krayon', 'AIMVS BUMPER', '', collisionFetch)).toEqual([]);
		expect(await discoverViaYouTubeSearch('Jackal', 'Fireflies', '', collisionFetch)).toEqual([]);
	});
});
