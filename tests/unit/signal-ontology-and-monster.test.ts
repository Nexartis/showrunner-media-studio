// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBetterSqliteD1 } from '../../packages/signal-core/src/d1-sqlite';
import {
	decideEntityMergeProposal,
	enqueueFrontierUrls,
	ensureSignalSchema,
	getEntityKnowledgeCard,
	hybridSearchChunks,
	indexDocumentAndCaptures,
	listOntologyGraph,
	listTopicFrontier,
	projectDossierToOntology,
	rewriteArticleSelection,
	upsertEntity,
	upsertSignalDoc
} from '../../packages/signal-core/src/index';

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
});
