// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Desktop-native SIGNAL Canonical Entity & Ontology Graph Engine:
// - Entity extraction & projection (creators, works, tools, genres, networks, platforms)
// - Directed typed ontology relationships + 3-hop recursive graph traversal
// - Entity knowledge cards with alias lineage, conflict flags & reversible HITL merges
// - Media harvesting into content-addressed local `.media/` directory
// - Recursive frontier URL scoring, wave deepening & gap harvesting

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { isSafePublicResearchUrl } from './adapters.ts';
import { normalizeSubjectKey, slugify } from './corpus.ts';
import type { SignalDatabase } from './types.ts';
import { cosineSimilarity, hashNgramEmbed } from './vector-search.ts';

export type EntityType = 'creator' | 'work' | 'tool' | 'network' | 'genre' | 'event' | 'sponsor' | 'show';

export interface SignalEntityNode {
	id: string;
	canonicalName: string;
	normalizedName: string;
	entityType: EntityType;
	entitySubtype: string;
	summary: string;
	aliases: string[];
	metadata: Record<string, unknown>;
	creatorDid?: string;
	primaryHandle?: string;
	primaryPlatform?: string;
	syncedToBrandingAt?: string | null;
	mentionCount?: number;
	claimCount?: number;
	updatedAt: string;
}

export interface SignalOntologyEdge {
	id: string;
	sourceEntityId: string;
	targetEntityId: string;
	sourceName?: string;
	targetName?: string;
	relationshipType: string;
	context: string;
	confidence: number;
}

export interface EntityMergeProposal {
	id: string;
	winnerEntityId: string;
	winnerName: string;
	loserEntityId: string;
	loserName: string;
	blockingScore: number;
	judgment: string;
	rationale: string;
	confidence: number;
	status: 'pending' | 'approved' | 'rejected' | 'reversed';
	createdAt: string;
}

export interface EntityKnowledgeCard {
	entity: SignalEntityNode;
	relationships: SignalOntologyEdge[];
	documents: Array<{ slug: string; title: string; role: string; researchStatus: string }>;
	claims: Array<{ id: string; claimText: string; confidence: string; verified: boolean }>;
	appearances: Array<{ issueNumber: number; compId: string | null; featuredWork: string; contentDid: string }>;
	conflicts: Array<{ id: string; conflictKind: string; rationale: string; resolution: string }>;
	mergeHistory: Array<{ id: string; loserEntityId: string; mergedAt: string; unmergedAt: string | null }>;
	media: Array<{ id: string; kind: string; sourceUrl: string; storagePath: string; altText: string }>;
}

export interface FrontierItem {
	id: string;
	topicId: string;
	url: string;
	title: string;
	depth: number;
	relevanceScore: number;
	priorityScore: number;
	onTarget: boolean;
	category: string;
	status: 'queued' | 'fetched' | 'skipped' | 'failed';
}

const KNOWN_AI_TOOLS = [
	'Suno',
	'Udio',
	'Runway',
	'Kling',
	'Midjourney',
	'ComfyUI',
	'Veo',
	'Sora',
	'Luma',
	'Pika',
	'Stable Diffusion',
	'Flux',
	'Hailuo',
	'Minimax',
	'LTX',
	'Wan',
	'Blender',
	'After Effects',
	'DaVinci Resolve',
	'Ableton'
];

function nowIso(): string {
	return new Date().toISOString();
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
	if (typeof raw !== 'string') return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

export function entityIdFor(entityType: EntityType, canonicalName: string): string {
	return `ent:${entityType}:${slugify(canonicalName) || 'unknown'}`;
}

export async function upsertEntity(
	db: SignalDatabase,
	input: {
		entityType: EntityType;
		canonicalName: string;
		entitySubtype?: string;
		summary?: string;
		aliases?: string[];
		metadata?: Record<string, unknown>;
	}
): Promise<SignalEntityNode> {
	const name = input.canonicalName.trim();
	const normalized = normalizeSubjectKey(name) || slugify(name) || 'entity';
	const id = entityIdFor(input.entityType, name);
	const now = nowIso();

	const existing = await db
		.prepare(`SELECT * FROM research_entities WHERE id = ?`)
		.bind(id)
		.first<Record<string, unknown>>();

	const existingAliases = existing ? safeJsonParse<string[]>(existing.aliases_json, []) : [];
	const mergedAliases = [...new Set([...existingAliases, ...(input.aliases ?? [])].filter(Boolean))];
	const existingMeta = existing ? safeJsonParse<Record<string, unknown>>(existing.metadata_json, {}) : {};
	const mergedMeta = { ...existingMeta, ...(input.metadata ?? {}) };
	const summary = input.summary?.trim() || String(existing?.summary ?? '');

	if (existing) {
		await db
			.prepare(
				`UPDATE research_entities
				 SET canonical_name = ?, entity_subtype = ?, summary = ?, aliases_json = ?, metadata_json = ?, updated_at = ?
				 WHERE id = ?`
			)
			.bind(
				name,
				input.entitySubtype ?? String(existing.entity_subtype ?? ''),
				summary,
				JSON.stringify(mergedAliases),
				JSON.stringify(mergedMeta),
				now,
				id
			)
			.run();
	} else {
		await db
			.prepare(
				`INSERT INTO research_entities
				 (id, canonical_name, normalized_name, entity_type, entity_subtype, summary, visibility, aliases_json, metadata_json, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, 'internal', ?, ?, ?, ?)`
			)
			.bind(
				id,
				name,
				normalized,
				input.entityType,
				input.entitySubtype ?? '',
				summary,
				JSON.stringify(mergedAliases),
				JSON.stringify(mergedMeta),
				now,
				now
			)
			.run();
	}

	return {
		id,
		canonicalName: name,
		normalizedName: normalized,
		entityType: input.entityType,
		entitySubtype: input.entitySubtype ?? String(existing?.entity_subtype ?? ''),
		summary,
		aliases: mergedAliases,
		metadata: mergedMeta,
		updatedAt: now
	};
}

export async function linkOntologyRelationship(
	db: SignalDatabase,
	input: {
		sourceEntityId: string;
		targetEntityId: string;
		relationshipType: string;
		context?: string;
		sourceDocSlug?: string | null;
		claimId?: string | null;
		confidence?: number;
	}
): Promise<void> {
	if (input.sourceEntityId === input.targetEntityId) return;
	const id = `rel-${createHash('sha256')
		.update(`${input.sourceEntityId}:${input.relationshipType}:${input.targetEntityId}`)
		.digest('hex')
		.slice(0, 16)}`;
	await db
		.prepare(
			`INSERT OR REPLACE INTO research_relationships
			 (id, source_entity_id, target_entity_id, source_doc_slug, relationship_type, context, claim_id, confidence, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(
			id,
			input.sourceEntityId,
			input.targetEntityId,
			input.sourceDocSlug ?? null,
			input.relationshipType,
			input.context ?? '',
			input.claimId ?? null,
			input.confidence ?? 0.85,
			nowIso()
		)
		.run();
}

export async function projectDossierToOntology(
	db: SignalDatabase,
	input: {
		docSlug: string;
		subject: string;
		topicKind: string;
		featuredWork?: string;
		markdown: string;
		handles: Array<{ handle: string; platform: string }>;
		genre?: string;
		compId?: string | null;
		showTitle?: string | null;
		contentDid?: string | null;
		creatorDid?: string | null;
	}
): Promise<{ subjectEntity: SignalEntityNode; extractedCount: number; relationshipsCreated: number }> {
	const now = nowIso();
	const primaryType: EntityType =
		input.topicKind === 'tool'
			? 'tool'
			: input.topicKind === 'sponsor'
				? 'sponsor'
				: input.topicKind === 'event'
					? 'event'
					: input.topicKind === 'network'
						? 'network'
						: 'creator';

	const aliases = input.handles.map((h) => h.handle);
	const subjectEntity = await upsertEntity(db, {
		entityType: primaryType,
		canonicalName: input.subject,
		aliases,
		metadata: {
			topicKind: input.topicKind,
			handles: input.handles,
			...(input.creatorDid ? { creatorDid: input.creatorDid } : {})
		}
	});

	await db
		.prepare(
			`INSERT OR IGNORE INTO research_document_entities (doc_slug, entity_id, role) VALUES (?, ?, 'subject')`
		)
		.bind(input.docSlug, subjectEntity.id)
		.run();

	// Link creator_entity_links for Brand Review / OCME DID bridge
	if (primaryType === 'creator') {
		const primaryHandle = input.handles[0]?.handle ?? '';
		const primaryPlatform = input.handles[0]?.platform ?? 'x';
		const creatorKey = normalizeSubjectKey(input.subject) || slugify(input.subject) || 'creator';
		await db
			.prepare(
				`INSERT INTO creator_entity_links
				 (entity_id, creator_key, creator_did, primary_handle, primary_platform, verified_by, updated_at)
				 VALUES (?, ?, ?, ?, ?, 'monster', ?)
				 ON CONFLICT(entity_id) DO UPDATE SET
				   creator_did = CASE WHEN excluded.creator_did <> '' THEN excluded.creator_did ELSE creator_entity_links.creator_did END,
				   primary_handle = CASE WHEN excluded.primary_handle <> '' THEN excluded.primary_handle ELSE creator_entity_links.primary_handle END,
				   primary_platform = CASE WHEN excluded.primary_handle <> '' THEN excluded.primary_platform ELSE creator_entity_links.primary_platform END,
				   updated_at = excluded.updated_at`
			)
			.bind(
				subjectEntity.id,
				creatorKey,
				input.creatorDid ?? '',
				primaryHandle,
				primaryPlatform,
				now
			)
			.run();
	}

	let extractedCount = 1;
	let relationshipsCreated = 0;

	// Featured Work node
	if (input.featuredWork?.trim()) {
		const workEnt = await upsertEntity(db, {
			entityType: 'work',
			canonicalName: input.featuredWork.trim(),
			metadata: {
				creator: input.subject,
				...(input.contentDid ? { contentDid: input.contentDid } : {})
			}
		});
		await db
			.prepare(`INSERT OR IGNORE INTO research_document_entities (doc_slug, entity_id, role) VALUES (?, ?, 'mentioned')`)
			.bind(input.docSlug, workEnt.id)
			.run();
		await linkOntologyRelationship(db, {
			sourceEntityId: subjectEntity.id,
			targetEntityId: workEnt.id,
			relationshipType: 'created_work',
			context: `Featured track "${input.featuredWork.trim()}"`,
			sourceDocSlug: input.docSlug
		});
		extractedCount++;
		relationshipsCreated++;
	}

	// Show / Broadcast node
	if (input.compId && input.showTitle) {
		const showEnt = await upsertEntity(db, {
			entityType: 'show',
			canonicalName: input.showTitle,
			metadata: { compId: input.compId }
		});
		await linkOntologyRelationship(db, {
			sourceEntityId: showEnt.id,
			targetEntityId: subjectEntity.id,
			relationshipType: 'features_creator',
			context: `Scheduled in ${input.compId}`,
			sourceDocSlug: input.docSlug
		});
		extractedCount++;
		relationshipsCreated++;
	}

	// Genre node
	if (input.genre?.trim()) {
		const genreEnt = await upsertEntity(db, {
			entityType: 'genre',
			canonicalName: input.genre.trim()
		});
		await linkOntologyRelationship(db, {
			sourceEntityId: subjectEntity.id,
			targetEntityId: genreEnt.id,
			relationshipType: 'performs_genre',
			sourceDocSlug: input.docSlug
		});
		extractedCount++;
		relationshipsCreated++;
	}

	// Detect AI tools & production platforms mentioned in captured dossier with exact char spans
	const lower = input.markdown.toLowerCase();
	for (const tool of KNOWN_AI_TOOLS) {
		const idx = lower.indexOf(tool.toLowerCase());
		if (idx < 0) continue;
		const toolEnt = await upsertEntity(db, {
			entityType: 'tool',
			canonicalName: tool,
			entitySubtype: 'ai_media_tool'
		});
		await db
			.prepare(`INSERT OR IGNORE INTO research_document_entities (doc_slug, entity_id, role) VALUES (?, ?, 'mentioned')`)
			.bind(input.docSlug, toolEnt.id)
			.run();
		const snippetStart = Math.max(0, idx - 40);
		const snippetEnd = Math.min(input.markdown.length, idx + tool.length + 60);
		const evidence = input.markdown.slice(snippetStart, snippetEnd).replace(/\s+/g, ' ').trim();
		const mentionId = `men-${createHash('sha256').update(`${input.docSlug}:${toolEnt.id}:${idx}`).digest('hex').slice(0, 14)}`;
		await db
			.prepare(
				`INSERT OR REPLACE INTO research_entity_mentions
				 (id, doc_slug, entity_id, surface_form, evidence, char_start, char_end, confidence, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, 0.9, ?)`
			)
			.bind(mentionId, input.docSlug, toolEnt.id, tool, evidence, idx, idx + tool.length, now)
			.run();
		await linkOntologyRelationship(db, {
			sourceEntityId: subjectEntity.id,
			targetEntityId: toolEnt.id,
			relationshipType: 'uses_tool',
			context: evidence.slice(0, 140),
			sourceDocSlug: input.docSlug
		});
		extractedCount++;
		relationshipsCreated++;
	}

	// Detect platform presence nodes (X, YouTube, Spotify, Suno, Bandcamp, Instagram)
	for (const h of input.handles.slice(0, 4)) {
		const platformName = h.platform.toUpperCase();
		const netEnt = await upsertEntity(db, {
			entityType: 'network',
			canonicalName: platformName,
			entitySubtype: 'social_platform'
		});
		await linkOntologyRelationship(db, {
			sourceEntityId: subjectEntity.id,
			targetEntityId: netEnt.id,
			relationshipType: 'active_on',
			context: `${h.handle} (${h.platform})`,
			sourceDocSlug: input.docSlug
		});
		relationshipsCreated++;
	}

	// Scan for candidate duplicate entities via embedding similarity (blocking >= 0.80)
	await detectEntityMergeProposals(db, subjectEntity).catch(() => undefined);

	return { subjectEntity, extractedCount, relationshipsCreated };
}

export async function detectEntityMergeProposals(
	db: SignalDatabase,
	candidate: SignalEntityNode
): Promise<number> {
	const others = await db
		.prepare(
			`SELECT id, canonical_name, normalized_name, aliases_json FROM research_entities
			 WHERE entity_type = ? AND id <> ? LIMIT 200`
		)
		.bind(candidate.entityType, candidate.id)
		.all<{ id: string; canonical_name: string; normalized_name: string; aliases_json: string }>();

	const candVec = hashNgramEmbed(`${candidate.canonicalName} ${candidate.aliases.join(' ')}`);
	let created = 0;
	for (const other of others.results) {
		const otherAliases = safeJsonParse<string[]>(other.aliases_json, []);
		const otherVec = hashNgramEmbed(`${other.canonical_name} ${otherAliases.join(' ')}`);
		const score = cosineSimilarity(candVec, otherVec);
		const sharedAlias = candidate.aliases.some((a) =>
			otherAliases.map((x) => x.toLowerCase()).includes(a.toLowerCase())
		);
		if (score < 0.8 && !sharedAlias) continue;
		const [winnerId, loserId] = candidate.id < other.id ? [candidate.id, other.id] : [other.id, candidate.id];
		const propId = `mprop-${createHash('sha256').update(`${winnerId}:${loserId}`).digest('hex').slice(0, 14)}`;
		await db
			.prepare(
				`INSERT OR IGNORE INTO research_entity_merge_proposals
				 (id, winner_entity_id, loser_entity_id, blocking_score, judgment, rationale, confidence, status, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
			)
			.bind(
				propId,
				winnerId,
				loserId,
				Number(score.toFixed(3)),
				sharedAlias ? 'alias_match' : 'high_similarity',
				sharedAlias
					? `Shared verified handle/alias between "${candidate.canonicalName}" and "${other.canonical_name}".`
					: `High lexical/ngram similarity (${Math.round(score * 100)}%) between "${candidate.canonicalName}" and "${other.canonical_name}".`,
				Number(Math.min(0.98, Math.max(score, sharedAlias ? 0.92 : score)).toFixed(2)),
				nowIso()
			)
			.run();
		created++;
	}
	return created;
}

export async function decideEntityMergeProposal(
	db: SignalDatabase,
	proposalId: string,
	decision: 'approve' | 'reject' | 'reverse',
	actor = 'operator'
): Promise<{ ok: boolean; status: string }> {
	const prop = await db
		.prepare(`SELECT * FROM research_entity_merge_proposals WHERE id = ?`)
		.bind(proposalId)
		.first<Record<string, unknown>>();
	if (!prop) return { ok: false, status: 'not_found' };
	const now = nowIso();
	const winnerId = String(prop.winner_entity_id);
	const loserId = String(prop.loser_entity_id);

	if (decision === 'reject') {
		await db
			.prepare(`UPDATE research_entity_merge_proposals SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?`)
			.bind(actor, now, proposalId)
			.run();
		return { ok: true, status: 'rejected' };
	}

	if (decision === 'approve') {
		const loser = await db.prepare(`SELECT * FROM research_entities WHERE id = ?`).bind(loserId).first<Record<string, unknown>>();
		const winner = await db.prepare(`SELECT * FROM research_entities WHERE id = ?`).bind(winnerId).first<Record<string, unknown>>();
		if (!loser || !winner) return { ok: false, status: 'entity_missing' };

		const mergeId = `mrg-${randomUUID().slice(0, 12)}`;
		await db
			.prepare(
				`INSERT INTO research_entity_merges
				 (id, proposal_id, winner_entity_id, loser_entity_id, loser_snapshot_json, merged_by, merged_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`
			)
			.bind(mergeId, proposalId, winnerId, loserId, JSON.stringify(loser), actor, now)
			.run();

		// Absorb loser's aliases into winner
		const winnerAliases = safeJsonParse<string[]>(winner.aliases_json, []);
		const loserAliases = safeJsonParse<string[]>(loser.aliases_json, []);
		const mergedAliases = [...new Set([...winnerAliases, String(loser.canonical_name), ...loserAliases])];
		await db
			.prepare(`UPDATE research_entities SET aliases_json = ?, updated_at = ? WHERE id = ?`)
			.bind(JSON.stringify(mergedAliases), now, winnerId)
			.run();

		// Record & repoint relationships for lossless unmerge
		const rels = await db
			.prepare(`SELECT id, source_entity_id, target_entity_id FROM research_relationships WHERE source_entity_id = ? OR target_entity_id = ?`)
			.bind(loserId, loserId)
			.all<{ id: string; source_entity_id: string; target_entity_id: string }>();
		for (const rel of rels.results) {
			await db
				.prepare(`INSERT INTO research_entity_merge_links (merge_id, table_name, row_key, previous_entity_id) VALUES (?, 'research_relationships', ?, ?)`)
				.bind(mergeId, rel.id, loserId)
				.run();
			if (rel.source_entity_id === loserId) {
				await db.prepare(`UPDATE research_relationships SET source_entity_id = ? WHERE id = ?`).bind(winnerId, rel.id).run();
			}
			if (rel.target_entity_id === loserId) {
				await db.prepare(`UPDATE research_relationships SET target_entity_id = ? WHERE id = ?`).bind(winnerId, rel.id).run();
			}
		}

		await db
			.prepare(`UPDATE research_entity_merge_proposals SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?`)
			.bind(actor, now, proposalId)
			.run();
		return { ok: true, status: 'approved' };
	}

	// Reverse / unmerge
	const merge = await db
		.prepare(`SELECT * FROM research_entity_merges WHERE proposal_id = ? AND unmerged_at IS NULL ORDER BY merged_at DESC LIMIT 1`)
		.bind(proposalId)
		.first<Record<string, unknown>>();
	if (merge) {
		const links = await db
			.prepare(`SELECT * FROM research_entity_merge_links WHERE merge_id = ?`)
			.bind(String(merge.id))
			.all<{ table_name: string; row_key: string; previous_entity_id: string }>();
		for (const link of links.results) {
			if (link.table_name === 'research_relationships') {
				await db
					.prepare(`UPDATE research_relationships SET source_entity_id = CASE WHEN source_entity_id = ? THEN ? ELSE source_entity_id END, target_entity_id = CASE WHEN target_entity_id = ? THEN ? ELSE target_entity_id END WHERE id = ?`)
					.bind(winnerId, link.previous_entity_id, winnerId, link.previous_entity_id, link.row_key)
					.run();
			}
		}
		await db.prepare(`UPDATE research_entity_merges SET unmerged_at = ? WHERE id = ?`).bind(now, String(merge.id)).run();
	}
	await db
		.prepare(`UPDATE research_entity_merge_proposals SET status = 'reversed', decided_by = ?, decided_at = ? WHERE id = ?`)
		.bind(actor, now, proposalId)
		.run();
	return { ok: true, status: 'reversed' };
}

export async function listOntologyGraph(
	db: SignalDatabase,
	options: { entityType?: string | null; showCompId?: string | null; limit?: number } = {}
): Promise<{
	entities: SignalEntityNode[];
	relationships: SignalOntologyEdge[];
	proposals: EntityMergeProposal[];
}> {
	const limit = Math.min(200, Math.max(10, options.limit ?? 80));
	const entityRows = await db
		.prepare(
			options.entityType
				? `SELECT e.*, l.creator_did, l.primary_handle, l.primary_platform, l.synced_to_branding_at,
				     (SELECT COUNT(*) FROM research_entity_mentions m WHERE m.entity_id = e.id) AS mention_count
				   FROM research_entities e
				   LEFT JOIN creator_entity_links l ON l.entity_id = e.id
				   WHERE e.entity_type = ?
				   ORDER BY e.updated_at DESC LIMIT ?`
				: `SELECT e.*, l.creator_did, l.primary_handle, l.primary_platform, l.synced_to_branding_at,
				     (SELECT COUNT(*) FROM research_entity_mentions m WHERE m.entity_id = e.id) AS mention_count
				   FROM research_entities e
				   LEFT JOIN creator_entity_links l ON l.entity_id = e.id
				   ORDER BY e.updated_at DESC LIMIT ?`
		)
		.bind(...(options.entityType ? [options.entityType, limit] : [limit]))
		.all<Record<string, unknown>>();

	const entities: SignalEntityNode[] = entityRows.results.map((r) => ({
		id: String(r.id),
		canonicalName: String(r.canonical_name),
		normalizedName: String(r.normalized_name),
		entityType: String(r.entity_type) as EntityType,
		entitySubtype: String(r.entity_subtype ?? ''),
		summary: String(r.summary ?? ''),
		aliases: safeJsonParse<string[]>(r.aliases_json, []),
		metadata: safeJsonParse<Record<string, unknown>>(r.metadata_json, {}),
		creatorDid: r.creator_did ? String(r.creator_did) : undefined,
		primaryHandle: r.primary_handle ? String(r.primary_handle) : undefined,
		primaryPlatform: r.primary_platform ? String(r.primary_platform) : undefined,
		syncedToBrandingAt: r.synced_to_branding_at ? String(r.synced_to_branding_at) : null,
		mentionCount: Number(r.mention_count ?? 0),
		updatedAt: String(r.updated_at)
	}));

	const entityById = new Map(entities.map((e) => [e.id, e]));
	const relRows = await db
		.prepare(
			`SELECT id, source_entity_id, target_entity_id, relationship_type, context, confidence
			 FROM research_relationships ORDER BY created_at DESC LIMIT 200`
		)
		.all<Record<string, unknown>>();

	const relationships: SignalOntologyEdge[] = relRows.results
		.filter((r) => entityById.has(String(r.source_entity_id)) && entityById.has(String(r.target_entity_id)))
		.map((r) => ({
			id: String(r.id),
			sourceEntityId: String(r.source_entity_id),
			targetEntityId: String(r.target_entity_id),
			sourceName: entityById.get(String(r.source_entity_id))?.canonicalName,
			targetName: entityById.get(String(r.target_entity_id))?.canonicalName,
			relationshipType: String(r.relationship_type),
			context: String(r.context ?? ''),
			confidence: Number(r.confidence ?? 0.85)
		}));

	const propRows = await db
		.prepare(
			`SELECT p.*, w.canonical_name AS winner_name, l.canonical_name AS loser_name
			 FROM research_entity_merge_proposals p
			 LEFT JOIN research_entities w ON w.id = p.winner_entity_id
			 LEFT JOIN research_entities l ON l.id = p.loser_entity_id
			 ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END, p.blocking_score DESC LIMIT 30`
		)
		.all<Record<string, unknown>>();

	const proposals: EntityMergeProposal[] = propRows.results.map((r) => ({
		id: String(r.id),
		winnerEntityId: String(r.winner_entity_id),
		winnerName: String(r.winner_name ?? r.winner_entity_id),
		loserEntityId: String(r.loser_entity_id),
		loserName: String(r.loser_name ?? r.loser_entity_id),
		blockingScore: Number(r.blocking_score ?? 0),
		judgment: String(r.judgment ?? ''),
		rationale: String(r.rationale ?? ''),
		confidence: Number(r.confidence ?? 0),
		status: String(r.status) as EntityMergeProposal['status'],
		createdAt: String(r.created_at)
	}));

	return { entities, relationships, proposals };
}

export async function getEntityKnowledgeCard(
	db: SignalDatabase,
	entityId: string
): Promise<EntityKnowledgeCard | null> {
	const row = await db
		.prepare(
			`SELECT e.*, l.creator_did, l.primary_handle, l.primary_platform, l.synced_to_branding_at
			 FROM research_entities e
			 LEFT JOIN creator_entity_links l ON l.entity_id = e.id
			 WHERE e.id = ?`
		)
		.bind(entityId)
		.first<Record<string, unknown>>();
	if (!row) return null;

	const entity: SignalEntityNode = {
		id: String(row.id),
		canonicalName: String(row.canonical_name),
		normalizedName: String(row.normalized_name),
		entityType: String(row.entity_type) as EntityType,
		entitySubtype: String(row.entity_subtype ?? ''),
		summary: String(row.summary ?? ''),
		aliases: safeJsonParse<string[]>(row.aliases_json, []),
		metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
		creatorDid: row.creator_did ? String(row.creator_did) : undefined,
		primaryHandle: row.primary_handle ? String(row.primary_handle) : undefined,
		primaryPlatform: row.primary_platform ? String(row.primary_platform) : undefined,
		syncedToBrandingAt: row.synced_to_branding_at ? String(row.synced_to_branding_at) : null,
		updatedAt: String(row.updated_at)
	};

	const [relRows, docRows, appRows, confRows, mergeRows] = await Promise.all([
		db
			.prepare(
				`SELECT r.*, se.canonical_name AS src_name, te.canonical_name AS tgt_name
				 FROM research_relationships r
				 LEFT JOIN research_entities se ON se.id = r.source_entity_id
				 LEFT JOIN research_entities te ON te.id = r.target_entity_id
				 WHERE r.source_entity_id = ? OR r.target_entity_id = ? LIMIT 40`
			)
			.bind(entityId, entityId)
			.all<Record<string, unknown>>(),
		db
			.prepare(
				`SELECT de.doc_slug, de.role, d.title, COALESCE(rd.research_status, 'needs_review') AS research_status
				 FROM research_document_entities de
				 JOIN docs d ON d.slug = de.doc_slug
				 LEFT JOIN research_documents rd ON rd.doc_slug = de.doc_slug
				 WHERE de.entity_id = ? LIMIT 20`
			)
			.bind(entityId)
			.all<Record<string, unknown>>(),
		db
			.prepare(
				`SELECT issue_number, comp_id, featured_work, content_did
				 FROM research_issue_appearances WHERE subject_entity_id = ? ORDER BY issue_number DESC LIMIT 20`
			)
			.bind(entityId)
			.all<Record<string, unknown>>(),
		db
			.prepare(
				`SELECT id, conflict_kind, rationale, resolution FROM research_claim_conflicts WHERE entity_id = ? LIMIT 15`
			)
			.bind(entityId)
			.all<Record<string, unknown>>(),
		db
			.prepare(
				`SELECT id, loser_entity_id, merged_at, unmerged_at FROM research_entity_merges WHERE winner_entity_id = ? ORDER BY merged_at DESC LIMIT 10`
			)
			.bind(entityId)
			.all<Record<string, unknown>>()
	]);

	const docSlugs = docRows.results.map((d) => String(d.doc_slug));
	let claims: EntityKnowledgeCard['claims'] = [];
	if (docSlugs.length > 0) {
		const claimRows = await db
			.prepare(
				`SELECT id, claim_text, confidence, verified FROM research_claims WHERE doc_slug = ? LIMIT 20`
			)
			.bind(docSlugs[0])
			.all<Record<string, unknown>>();
		claims = claimRows.results.map((c) => ({
			id: String(c.id),
			claimText: String(c.claim_text),
			confidence: String(c.confidence ?? 'observed'),
			verified: Number(c.verified ?? 0) === 1
		}));
	}

	const mediaRows = await db
		.prepare(
			`SELECT m.id, m.kind, m.source_url, m.storage_path, m.alt_text
			 FROM research_media m
			 JOIN research_topics t ON t.id = m.topic_id
			 WHERE t.source_doc_slug = ? ORDER BY m.relevance_score DESC LIMIT 8`
		)
		.bind(docSlugs[0] ?? '')
		.all<Record<string, unknown>>();

	return {
		entity,
		relationships: relRows.results.map((r) => ({
			id: String(r.id),
			sourceEntityId: String(r.source_entity_id),
			targetEntityId: String(r.target_entity_id),
			sourceName: String(r.src_name ?? r.source_entity_id),
			targetName: String(r.tgt_name ?? r.target_entity_id),
			relationshipType: String(r.relationship_type),
			context: String(r.context ?? ''),
			confidence: Number(r.confidence ?? 0.85)
		})),
		documents: docRows.results.map((d) => ({
			slug: String(d.doc_slug),
			title: String(d.title),
			role: String(d.role),
			researchStatus: String(d.research_status)
		})),
		claims,
		appearances: appRows.results.map((a) => ({
			issueNumber: Number(a.issue_number),
			compId: a.comp_id ? String(a.comp_id) : null,
			featuredWork: String(a.featured_work ?? ''),
			contentDid: String(a.content_did ?? '')
		})),
		conflicts: confRows.results.map((c) => ({
			id: String(c.id),
			conflictKind: String(c.conflict_kind),
			rationale: String(c.rationale ?? ''),
			resolution: String(c.resolution ?? 'open')
		})),
		mergeHistory: mergeRows.results.map((m) => ({
			id: String(m.id),
			loserEntityId: String(m.loser_entity_id),
			mergedAt: String(m.merged_at),
			unmergedAt: m.unmerged_at ? String(m.unmerged_at) : null
		})),
		media: mediaRows.results.map((m) => ({
			id: String(m.id),
			kind: String(m.kind),
			sourceUrl: String(m.source_url),
			storagePath: String(m.storage_path),
			altText: String(m.alt_text ?? '')
		}))
	};
}

export async function enqueueFrontierUrls(
	db: SignalDatabase,
	input: {
		topicId: string;
		parentCaptureId?: string | null;
		subject: string;
		featuredWork?: string;
		urls: string[];
		depth: number;
	}
): Promise<number> {
	if (input.depth > 3) return 0;
	const tokens = `${input.subject} ${input.featuredWork ?? ''}`
		.toLowerCase()
		.split(/\s+/)
		.filter((t) => t.length >= 3);
	let added = 0;
	for (const raw of input.urls.slice(0, 20)) {
		if (!isSafePublicResearchUrl(raw)) continue;
		const lower = raw.toLowerCase();
		if (/\.(css|js|svg|ico|woff|ttf)(\?|$)/i.test(lower)) continue;
		if (/(privacy|terms|cookie|login|signup|share\?|intent\/tweet)/i.test(lower)) continue;

		const tokenMatches = tokens.filter((t) => lower.includes(t)).length;
		const isSocial = /(x\.com|twitter\.com|youtube\.com|youtu\.be|instagram\.com|bandcamp\.com|suno\.com|udio\.com|spotify\.com)/i.test(
			lower
		);
		const relevance = Math.min(1, 0.35 + tokenMatches * 0.2 + (isSocial ? 0.3 : 0));
		const priority = Number((0.6 * relevance + 0.25 * (1 / input.depth) + 0.15 * (isSocial ? 1 : 0.4)).toFixed(3));
		const onTarget = relevance >= 0.5 ? 1 : 0;
		const category = isSocial ? 'profile' : lower.includes('interview') ? 'interview' : 'reference';
		const id = `fr-${createHash('sha256').update(`${input.topicId}:${raw}`).digest('hex').slice(0, 14)}`;

		const res = await db
			.prepare(
				`INSERT OR IGNORE INTO research_url_frontier
				 (id, topic_id, parent_capture_id, url, title, depth, relevance_score, priority_score, on_target, category, status, discovered_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`
			)
			.bind(
				id,
				input.topicId,
				input.parentCaptureId ?? null,
				raw,
				raw.slice(0, 140),
				input.depth,
				Number(relevance.toFixed(2)),
				priority,
				onTarget,
				category,
				nowIso()
			)
			.run();
		if (res.meta.changes > 0) added++;
	}
	return added;
}

export async function listTopicFrontier(
	db: SignalDatabase,
	topicId: string
): Promise<FrontierItem[]> {
	const rows = await db
		.prepare(
			`SELECT * FROM research_url_frontier WHERE topic_id = ? ORDER BY CASE status WHEN 'queued' THEN 0 ELSE 1 END, priority_score DESC LIMIT 40`
		)
		.bind(topicId)
		.all<Record<string, unknown>>();
	return rows.results.map((r) => ({
		id: String(r.id),
		topicId: String(r.topic_id),
		url: String(r.url),
		title: String(r.title ?? r.url),
		depth: Number(r.depth ?? 1),
		relevanceScore: Number(r.relevance_score ?? 0.5),
		priorityScore: Number(r.priority_score ?? 0.5),
		onTarget: Number(r.on_target ?? 1) === 1,
		category: String(r.category ?? 'reference'),
		status: String(r.status) as FrontierItem['status']
	}));
}

export async function harvestMediaAssets(
	db: SignalDatabase,
	input: {
		topicId: string;
		captureId?: string | null;
		workspaceRoot: string;
		imageUrls: string[];
		subject: string;
		fetchFn?: typeof fetch;
	}
): Promise<number> {
	const fetchFn = input.fetchFn ?? fetch;
	let saved = 0;
	for (const imgUrl of input.imageUrls.slice(0, 3)) {
		if (!isSafePublicResearchUrl(imgUrl)) continue;
		try {
			const res = await fetchFn(imgUrl, { signal: AbortSignal.timeout(7_000) });
			if (!res.ok) continue;
			const contentType = res.headers.get('content-type') || 'image/jpeg';
			if (!contentType.startsWith('image/')) continue;
			const arr = new Uint8Array(await res.arrayBuffer());
			if (arr.byteLength < 1024 || arr.byteLength > 8 * 1024 * 1024) continue;
			const sha = createHash('sha256').update(arr).digest('hex');
			const ext = extname(new URL(imgUrl).pathname).replace(/[^.a-z0-9]/gi, '') || '.jpg';
			const relPath = join('content', '.media', input.topicId, sha.slice(0, 2), `${sha}${ext}`);
			const absPath = join(input.workspaceRoot, relPath);
			await mkdir(join(input.workspaceRoot, 'content', '.media', input.topicId, sha.slice(0, 2)), {
				recursive: true
			});
			await writeFile(absPath, arr);
			const id = `med-${sha.slice(0, 14)}`;
			await db
				.prepare(
					`INSERT OR IGNORE INTO research_media
					 (id, topic_id, capture_id, kind, source_url, storage_path, content_sha256, mime, byte_size, alt_text, relevance_score, created_at)
					 VALUES (?, ?, ?, 'og_image', ?, ?, ?, ?, ?, ?, 0.85, ?)`
				)
				.bind(
					id,
					input.topicId,
					input.captureId ?? null,
					imgUrl,
					relPath,
					sha,
					contentType.split(';')[0],
					arr.byteLength,
					`${input.subject} captured reference visual`,
					nowIso()
				)
				.run();
			saved++;
		} catch {
			// Best-effort media harvest
		}
	}
	return saved;
}
