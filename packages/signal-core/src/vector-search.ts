// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Local-first Hybrid Vector (packed Float32 hash_ngram) + FTS5 + RRF Fusion
// Search Engine for desktop SIGNAL Research Monster (100% offline capable).

import { createHash } from 'node:crypto';
import type { SignalDatabase } from './types.ts';

const EMBED_DIM = 128;

export function hashNgramEmbed(text: string, dim = EMBED_DIM): Float32Array {
	const vec = new Float32Array(dim);
	const clean = text.toLowerCase().replace(/[^a-z0-9@#_\s]+/g, ' ').replace(/\s+/g, ' ').trim();
	if (!clean) return vec;
	const tokens = clean.split(' ').filter((t) => t.length >= 2);
	for (const tok of tokens) {
		// Unigram + char trigrams for typo/alias resilience
		const grams = [tok];
		if (tok.length >= 4) {
			for (let i = 0; i <= tok.length - 3; i++) {
				grams.push(tok.slice(i, i + 3));
			}
		}
		for (const g of grams) {
			let h = 2166136261;
			for (let i = 0; i < g.length; i++) {
				h ^= g.charCodeAt(i);
				h = Math.imul(h, 16777619);
			}
			const idx = (h >>> 0) % dim;
			const sign = (h & 1) === 0 ? 1 : -1;
			vec[idx] += sign;
		}
	}
	let normSq = 0;
	for (let i = 0; i < dim; i++) normSq += vec[i] * vec[i];
	const norm = Math.sqrt(normSq);
	if (norm > 0) {
		for (let i = 0; i < dim; i++) vec[i] /= norm;
	}
	return vec;
}

export function packFloat32(vec: Float32Array): string {
	return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength).toString('base64');
}

export function unpackFloat32(b64: string): Float32Array {
	const buf = Buffer.from(b64, 'base64');
	return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
	const len = Math.min(a.length, b.length);
	let dot = 0;
	for (let i = 0; i < len; i++) dot += a[i] * b[i];
	return dot;
}

export function chunkMarkdown(markdown: string, maxChars = 700): Array<{
	headingPath: string;
	lineStart: number;
	body: string;
}> {
	const lines = markdown.split(/\r?\n/);
	const chunks: Array<{ headingPath: string; lineStart: number; body: string }> = [];
	let currentHeading = 'Overview';
	let buf: string[] = [];
	let startLine = 1;

	function flush() {
		const body = buf.join('\n').trim();
		if (body.length >= 25) {
			chunks.push({ headingPath: currentHeading, lineStart: startLine, body });
		}
		buf = [];
	}

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
		if (hMatch) {
			flush();
			currentHeading = hMatch[2].trim().slice(0, 120);
			startLine = i + 1;
			continue;
		}
		if (buf.join('\n').length + line.length > maxChars && buf.length > 0) {
			flush();
			startLine = i + 1;
		}
		buf.push(line);
	}
	flush();
	return chunks;
}

export async function indexDocumentAndCaptures(
	db: SignalDatabase,
	input: {
		topicId?: string | null;
		docSlug?: string | null;
		title: string;
		markdown: string;
		sourceKind?: 'doc' | 'capture' | 'transcript' | 'media';
	}
): Promise<{ chunkCount: number }> {
	const now = new Date().toISOString();
	const sourceKind = input.sourceKind ?? 'doc';
	const chunks = chunkMarkdown(input.markdown);

	if (input.docSlug && sourceKind === 'doc') {
		await db.prepare(`DELETE FROM research_doc_chunks WHERE doc_slug = ?`).bind(input.docSlug).run();
		await db.prepare(`DELETE FROM research_doc_chunk_fts WHERE doc_slug = ?`).bind(input.docSlug).run();
		await db
			.prepare(`DELETE FROM research_index_chunks WHERE doc_slug = ? AND source_kind = 'doc'`)
			.bind(input.docSlug)
			.run();
	}

	let count = 0;
	for (let i = 0; i < chunks.length; i++) {
		const c = chunks[i];
		const contextual = `${input.title} · ${c.headingPath}\n${c.body}`;
		const vec = hashNgramEmbed(contextual);
		const vecB64 = packFloat32(vec);
		const id = `chk-${createHash('sha256')
			.update(`${input.docSlug ?? ''}:${input.topicId ?? ''}:${sourceKind}:${i}:${c.body.slice(0, 80)}`)
			.digest('hex')
			.slice(0, 16)}`;

		if (input.docSlug && sourceKind === 'doc') {
			const tokenCount = c.body.split(/\s+/).filter(Boolean).length;
			await db
				.prepare(
					`INSERT OR REPLACE INTO research_doc_chunks
					 (id, doc_slug, heading_path, position, line_start, token_count, chunker_version, body)
					 VALUES (?, ?, ?, ?, ?, ?, 'v2', ?)`
				)
				.bind(id, input.docSlug, c.headingPath, i, c.lineStart, tokenCount, c.body)
				.run();
			await db
				.prepare(
					`INSERT INTO research_doc_chunk_fts (chunk_id, doc_slug, heading_path, body) VALUES (?, ?, ?, ?)`
				)
				.bind(id, input.docSlug, c.headingPath, c.body)
				.run();
		}

		await db
			.prepare(
				`INSERT OR REPLACE INTO research_index_chunks
				 (id, topic_id, doc_slug, source_kind, modality, chunk_text, embed_model, embed_dim, vector_b64, vector_norm, created_at)
				 VALUES (?, ?, ?, ?, 'text', ?, 'hash_ngram_v1', ?, ?, 1.0, ?)`
			)
			.bind(id, input.topicId ?? null, input.docSlug ?? null, sourceKind, contextual, EMBED_DIM, vecB64, now)
			.run();

		await db.prepare(`DELETE FROM research_chunk_fts WHERE chunk_id = ?`).bind(id).run();
		await db
			.prepare(
				`INSERT INTO research_chunk_fts (chunk_id, topic_id, source_kind, chunk_text) VALUES (?, ?, ?, ?)`
			)
			.bind(id, input.topicId ?? '', sourceKind, contextual)
			.run();
		count++;
	}

	if (input.topicId) {
		await db
			.prepare(
				`INSERT INTO research_index_jobs (id, topic_id, embed_model, chunk_count, status, created_at, completed_at)
				 VALUES (?, ?, 'hash_ngram_v1', ?, 'succeeded', ?, ?)`
			)
			.bind(`idx-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, input.topicId, count, now, now)
			.run();
	}

	return { chunkCount: count };
}

export interface HybridSearchHit {
	chunkId: string;
	docSlug: string | null;
	topicId: string | null;
	sourceKind: string;
	excerpt: string;
	rrfScore: number;
	vectorScore: number;
	lexicalRank: number | null;
}

export async function hybridSearchChunks(
	db: SignalDatabase,
	query: string,
	options: { topicId?: string | null; limit?: number } = {}
): Promise<HybridSearchHit[]> {
	const clean = query.trim();
	if (!clean) return [];
	const limit = Math.min(30, Math.max(1, options.limit ?? 12));
	const qVec = hashNgramEmbed(clean);
	const ftsTerms = clean
		.replace(/[^a-zA-Z0-9@#_\s]+/g, ' ')
		.split(/\s+/)
		.filter((t) => t.length >= 2)
		.slice(0, 8)
		.map((t) => `"${t}"`)
		.join(' OR ');

	// 1. Lexical FTS5 candidates
	const lexRanks = new Map<string, number>();
	if (ftsTerms) {
		try {
			const lexRows = await db
				.prepare(
					options.topicId
						? `SELECT chunk_id FROM research_chunk_fts WHERE topic_id = ? AND research_chunk_fts MATCH ? LIMIT 40`
						: `SELECT chunk_id FROM research_chunk_fts WHERE research_chunk_fts MATCH ? LIMIT 40`
				)
				.bind(...(options.topicId ? [options.topicId, ftsTerms] : [ftsTerms]))
				.all<{ chunk_id: string }>();
			lexRows.results.forEach((r, idx) => lexRanks.set(r.chunk_id, idx + 1));
		} catch {
			// FTS syntax fallback
		}
	}

	// 2. Vector cosine scan over local chunks
	const chunkRows = await db
		.prepare(
			options.topicId
				? `SELECT id, topic_id, doc_slug, source_kind, chunk_text, vector_b64 FROM research_index_chunks WHERE topic_id = ? LIMIT 400`
				: `SELECT id, topic_id, doc_slug, source_kind, chunk_text, vector_b64 FROM research_index_chunks ORDER BY created_at DESC LIMIT 600`
		)
		.bind(...(options.topicId ? [options.topicId] : []))
		.all<{
			id: string;
			topic_id: string | null;
			doc_slug: string | null;
			source_kind: string;
			chunk_text: string;
			vector_b64: string;
		}>();

	const scored = chunkRows.results.map((row) => {
		const vecScore = cosineSimilarity(qVec, unpackFloat32(row.vector_b64));
		return { row, vecScore };
	});
	scored.sort((a, b) => b.vecScore - a.vecScore);
	const vecRanks = new Map<string, number>();
	scored.forEach((entry, idx) => {
		if (entry.vecScore > 0.05) vecRanks.set(entry.row.id, idx + 1);
	});

	// 3. Reciprocal Rank Fusion (k = 60)
	const K = 60;
	const fused: HybridSearchHit[] = [];
	for (const { row, vecScore } of scored) {
		const lRank = lexRanks.get(row.id) ?? null;
		const vRank = vecRanks.get(row.id) ?? null;
		if (lRank === null && vRank === null) continue;
		const rrf = (lRank ? 1 / (K + lRank) : 0) + (vRank ? 1 / (K + vRank) : 0);
		fused.push({
			chunkId: row.id,
			docSlug: row.doc_slug,
			topicId: row.topic_id,
			sourceKind: row.source_kind,
			excerpt: row.chunk_text.slice(0, 320),
			rrfScore: Number(rrf.toFixed(5)),
			vectorScore: Number(vecScore.toFixed(3)),
			lexicalRank: lRank
		});
	}
	fused.sort((a, b) => b.rrfScore - a.rrfScore);
	const top = fused.slice(0, limit);

	// Log query telemetry
	const maxScore = top[0]?.rrfScore ?? 0;
	const sufficiency = top.length >= 3 && maxScore >= 0.015 ? 'sufficient' : top.length > 0 ? 'partial' : 'gap';
	await db
		.prepare(
			`INSERT INTO research_query_runs (id, query, topic_id, hit_count, max_score, sufficiency, disposition, reranked, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
		)
		.bind(
			`qrun-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
			clean,
			options.topicId ?? null,
			top.length,
			maxScore,
			sufficiency,
			top.length > 0 ? 'answered' : 'harvest_gap',
			new Date().toISOString()
		)
		.run()
		.catch(() => undefined);

	return top;
}
