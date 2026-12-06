// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Unified SOTA Multimodal Knowledge Graph & Search Bridge:
// Connects Showrunner Media Studio's Deep Catalog Intelligence (`catalog-intelligence.db`)
// with SIGNAL Research (`signal.sqlite`) into ONE local-first GraphRAG brain:
//  - Phase 1: Multilingual Neural Text Embeddings (Xenova/multilingual-e5-small, 384-dim)
//             shared across BOTH catalog-intelligence.db and signal.sqlite + Ontology Projection
//  - Phase 2: Multimodal Visual CLIP Embeddings (Xenova/clip-vit-base-patch32, 512-dim) over
//             persisted 3x3 keyframe contact sheets + 16-dim Sonic/Pacing DSP vectors + Top-K Graph Edges
//  - Phase 3: 4-Way RRF + Local ONNX Cross-Encoder Reranker (ms-marco-MiniLM-L-6-v2) +
//             Closed-Loop SIGNAL Research Gap Discovery & Queueing

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import {
	entityIdFor,
	getEntityKnowledgeCard,
	hybridSearchChunks,
	linkOntologyRelationship,
	normalizeSubjectKey,
	reembedSignalChunks,
	slugify,
	upsertEntity,
	type EntityKnowledgeCard,
	type HybridSearchHit,
	type SignalDatabase,
	type SignalEntityNode,
	type SignalTextEmbedder
} from '../../../../packages/signal-core/src/index';
import {
	buildSonicDspVector,
	bufferToFloat32,
	dotSimilarity,
	embedImageLocal,
	embedTextLocal,
	embedVisualQueryLocal,
	float32ToBuffer,
	getLocalOnnxModelStatus,
	NEURAL_TEXT_MODEL_ID,
	rerankPairsLocal,
	SONIC_DSP_DIM,
	SONIC_DSP_MODEL_ID,
	VISUAL_CLIP_MODEL_ID,
	type LocalModelRuntimeOptions
} from './neural-models';
import {
	CatalogIntelligenceStore,
	catalogIntelligenceDbPath,
	type CatalogSimilarityEdge,
	type DeepCatalogRecord,
	type ExplicitFlag,
	type IdealShowSlot,
	type SimilarityEdgeType
} from './store';

const KNOWN_CREATOR_TOOLS = [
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
	'Ableton',
	'ElevenLabs',
	'Hedra',
	'HeyGen'
];

function sha16(text: string): string {
	return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** Build the rich semantic passage representing a catalog video for 384-dim neural embedding & reranking. */
export function buildCatalogSemanticDocument(rec: DeepCatalogRecord): string {
	const parts: string[] = [
		`Title: ${rec.title}`,
		`Creator: ${rec.creatorName}${rec.handle ? ` (${rec.handle})` : ''}`,
		`Kind: ${rec.kind} · Format: ${rec.format} · Genre: ${rec.genre}`
	];
	if (rec.oneLinePitch) parts.push(`Pitch: ${rec.oneLinePitch}`);
	if (rec.artStyle) parts.push(`Style: ${rec.artStyle}`);
	if (rec.emotionalArc) parts.push(`Arc: ${rec.emotionalArc}`);
	if (rec.visualTone || rec.dominantPalette || rec.energyBand) {
		parts.push(
			`Aesthetics: tone=${rec.visualTone ?? 'unknown'}, palette=${rec.dominantPalette ?? 'unknown'}, energy=${rec.energyBand ?? 'unknown'}, pacing=${rec.visualPacing ?? 'unknown'}, bpm=${rec.bpm ?? 'unknown'}`
		);
	}
	if (rec.visualMotifs.length > 0) parts.push(`Visual motifs: ${rec.visualMotifs.join(', ')}`);
	if (rec.lyricalThemes.length > 0 || rec.themes.length > 0) {
		parts.push(`Themes: ${[...new Set([...rec.lyricalThemes, ...rec.themes])].join(', ')}`);
	}
	if (rec.moods.length > 0) parts.push(`Moods: ${rec.moods.join(', ')}`);
	if (rec.idealShowSlots.length > 0) parts.push(`Show slots: ${rec.idealShowSlots.join(', ')}`);
	if (rec.tags.length > 0) parts.push(`Tags: ${rec.tags.slice(0, 16).join(', ')}`);
	if (rec.description) parts.push(`Description: ${rec.description.slice(0, 420)}`);
	if (rec.signalSummary) parts.push(`SIGNAL context: ${rec.signalSummary.slice(0, 320)}`);
	if (rec.transcriptLanguage) parts.push(`Language: ${rec.transcriptLanguage}`);
	if (rec.transcriptText) parts.push(`Lyrics/Speech: ${rec.transcriptText.slice(0, 900)}`);
	return parts.join('\n').slice(0, 2400);
}

const COMPILED_CREATOR_TOOL_PATTERNS = KNOWN_CREATOR_TOOLS.map((tool) => ({
	tool,
	re: new RegExp(`\\b${tool.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
}));

export function detectMentionedAiTools(rec: DeepCatalogRecord): string[] {
	// Intentionally exclude raw song lyrics (`transcriptText`) so words like "runway", "flux", or "wan" in songs don't create false tool edges.
	const haystack = `${rec.title} ${rec.description} ${rec.tags.join(' ')} ${rec.signalSummary ?? ''}`;
	const found: string[] = [];
	for (const { tool, re } of COMPILED_CREATOR_TOOL_PATTERNS) {
		if (re.test(haystack)) found.push(tool);
	}
	return found;
}

export function createDesktopSignalEmbedder(options?: LocalModelRuntimeOptions): SignalTextEmbedder {
	return async (text, kind) => {
		const res = await embedTextLocal(text, kind, options);
		return { modelId: res.modelId, vector: res.vector };
	};
}

export interface SyncKnowledgeGraphOptions {
	artifactRoot: string;
	signalDb?: SignalDatabase | null;
	includeTextEmbeddings?: boolean;
	includeVisualEmbeddings?: boolean;
	includeSonicVectors?: boolean;
	recomputeSimilarityEdges?: boolean;
	projectToSignalOntology?: boolean;
	upgradeSignalChunks?: boolean;
	topKPerModality?: number;
	maxItems?: number;
	modelOptions?: LocalModelRuntimeOptions;
}

export interface SyncKnowledgeGraphResult {
	ok: true;
	catalogTotal: number;
	textEmbedded: number;
	textSkippedCached: number;
	visualEmbedded: number;
	visualSkippedCached: number;
	sonicEmbedded: number;
	similarityEdgesWritten: number;
	signalChunksUpgraded: number;
	signalEntitiesProjected: number;
	signalRelationshipsLinked: number;
	embeddingStats: ReturnType<CatalogIntelligenceStore['getEmbeddingStats']>;
	modelStatus: ReturnType<typeof getLocalOnnxModelStatus>;
	elapsedMs: number;
}

/**
 * Compute & cache multimodal embeddings (Text + CLIP Visual + Sonic DSP), build top-K
 * similarity edges, upgrade SIGNAL chunks to neural embeddings, and project catalog
 * entities/relationships into SIGNAL's ontology graph.
 */
export async function syncUnifiedKnowledgeGraph(
	options: SyncKnowledgeGraphOptions
): Promise<SyncKnowledgeGraphResult> {
	const t0 = Date.now();
	const includeText = options.includeTextEmbeddings !== false;
	const includeVisual = options.includeVisualEmbeddings !== false;
	const includeSonic = options.includeSonicVectors !== false;
	const recomputeEdges = options.recomputeSimilarityEdges !== false;
	const projectOntology = options.projectToSignalOntology !== false;
	const upgradeSignal = options.upgradeSignalChunks !== false;
	const topK = Math.max(2, Math.min(15, options.topKPerModality ?? 8));

	const store = new CatalogIntelligenceStore(catalogIntelligenceDbPath(options.artifactRoot));
	try {
		const allItems = store.listAll();
		const workItems = options.maxItems ? allItems.slice(0, options.maxItems) : allItems;

		let textEmbedded = 0;
		let textSkippedCached = 0;
		let visualEmbedded = 0;
		let visualSkippedCached = 0;
		let sonicEmbedded = 0;

		// 1. Embed Text (384-dim multilingual neural) + Visual (512-dim CLIP keyframes) + Sonic DSP (16-dim)
		for (const rec of workItems) {
			if (includeText) {
				const doc = buildCatalogSemanticDocument(rec);
				const contentHash = sha16(`text:${NEURAL_TEXT_MODEL_ID}:${doc}`);
				const existing = store.getEmbeddingMeta(rec.itemKey, 'text_neural');
				if (existing && existing.contentHash === contentHash && existing.modelId === NEURAL_TEXT_MODEL_ID) {
					textSkippedCached += 1;
				} else {
					const emb = await embedTextLocal(doc, 'passage', options.modelOptions);
					store.upsertEmbedding({
						itemKey: rec.itemKey,
						modality: 'text_neural',
						modelId: emb.modelId,
						dim: emb.dim,
						vectorBlob: float32ToBuffer(emb.vector),
						contentHash
					});
					textEmbedded += 1;
				}
			}

			if (includeVisual && rec.contactSheetPath && existsSync(rec.contactSheetPath)) {
				const st = statSync(rec.contactSheetPath);
				const sheetHash = sha16(`clip:${VISUAL_CLIP_MODEL_ID}:${rec.contactSheetPath}:${st.size}:${st.mtimeMs}`);
				const existing = store.getEmbeddingMeta(rec.itemKey, 'visual_clip');
				if (existing && existing.contentHash === sheetHash && existing.modelId === VISUAL_CLIP_MODEL_ID) {
					visualSkippedCached += 1;
				} else {
					const vis = await embedImageLocal(rec.contactSheetPath, options.modelOptions);
					if (vis) {
						store.upsertEmbedding({
							itemKey: rec.itemKey,
							modality: 'visual_clip',
							modelId: vis.modelId,
							dim: vis.dim,
							vectorBlob: float32ToBuffer(vis.vector),
							contentHash: sheetHash
						});
						visualEmbedded += 1;
					}
				}
			}

			if (includeSonic) {
				const sonicVec = buildSonicDspVector(rec);
				const sonicHash = sha16(
					`${SONIC_DSP_MODEL_ID}:${rec.bpm}:${rec.integratedLufs}:${rec.loudnessRangeLu}:${rec.energy}:${rec.energyBand}:${rec.visualTone}:${rec.colorSaturation}:${rec.dominantPalette}:${rec.visualPacing}:${rec.cutsPerMinute}:${rec.averageLuminance}:${rec.averageSaturation}:${rec.averageMotionDelta}:${rec.speechVsMusicHint}:${rec.tailDecayDb}:${rec.transcriptWordCount}`
				);
				const existing = store.getEmbeddingMeta(rec.itemKey, 'sonic_dsp');
				if (!existing || existing.contentHash !== sonicHash || existing.modelId !== SONIC_DSP_MODEL_ID) {
					store.upsertEmbedding({
						itemKey: rec.itemKey,
						modality: 'sonic_dsp',
						modelId: SONIC_DSP_MODEL_ID,
						dim: SONIC_DSP_DIM,
						vectorBlob: float32ToBuffer(sonicVec),
						contentHash: sonicHash
					});
					sonicEmbedded += 1;
				}
			}
		}

		// 2. Precompute Top-K Multi-Modal Nearest-Neighbor Similarity Edges
		let similarityEdgesWritten = 0;
		const byKey = new Map(allItems.map((r) => [r.itemKey, r]));
		const semanticTopMap = new Map<string, Array<{ targetKey: string; score: number }>>();
		const visualTopMap = new Map<string, Array<{ targetKey: string; score: number }>>();

		if (recomputeEdges) {
			const textVecs = new Map(
				store.listEmbeddings('text_neural').map((r) => [r.itemKey, bufferToFloat32(r.vectorBlob)])
			);
			const visualVecs = new Map(
				store.listEmbeddings('visual_clip').map((r) => [r.itemKey, bufferToFloat32(r.vectorBlob)])
			);
			const sonicVecs = new Map(
				store.listEmbeddings('sonic_dsp').map((r) => [r.itemKey, bufferToFloat32(r.vectorBlob)])
			);

			const keys = allItems.map((r) => r.itemKey);
			const edgesToSave: Array<Omit<CatalogSimilarityEdge, 'updatedAt'>> = [];

			const pushTopEdges = (
				sourceKey: string,
				edgeType: SimilarityEdgeType,
				scored: Array<{ targetKey: string; score: number; reason: string }>,
				minThreshold: number
			) => {
				scored.sort((a, b) => b.score - a.score);
				const top = scored.filter((s) => s.score >= minThreshold).slice(0, topK);
				for (const item of top) {
					edgesToSave.push({
						sourceKey,
						targetKey: item.targetKey,
						edgeType,
						score: Number(item.score.toFixed(4)),
						reason: item.reason
					});
				}
				return top;
			};

			for (const srcKey of keys) {
				const srcRec = byKey.get(srcKey)!;
				const srcText = textVecs.get(srcKey);
				const srcVis = visualVecs.get(srcKey);
				const srcSonic = sonicVecs.get(srcKey);

				const semList: Array<{ targetKey: string; score: number; reason: string }> = [];
				const visList: Array<{ targetKey: string; score: number; reason: string }> = [];
				const sonList: Array<{ targetKey: string; score: number; reason: string }> = [];
				const blendList: Array<{ targetKey: string; score: number; reason: string }> = [];

				for (const dstKey of keys) {
					if (dstKey === srcKey) continue;
					const dstRec = byKey.get(dstKey)!;
					const dstText = textVecs.get(dstKey);
					const dstVis = visualVecs.get(dstKey);
					const dstSonic = sonicVecs.get(dstKey);

					const sSem = srcText && dstText && srcText.length === dstText.length ? dotSimilarity(srcText, dstText) : 0;
					const sVis = srcVis && dstVis && srcVis.length === dstVis.length ? dotSimilarity(srcVis, dstVis) : 0;
					const sSon = srcSonic && dstSonic ? dotSimilarity(srcSonic, dstSonic) : 0;

					if (sSem > 0.35) {
						const sharedThemes = srcRec.lyricalThemes.filter((t) => dstRec.lyricalThemes.includes(t));
						semList.push({
							targetKey: dstKey,
							score: sSem,
							reason:
								sharedThemes.length > 0
									? `Shared themes: ${sharedThemes.slice(0, 3).join(', ')}`
									: `Semantic cosine ${(sSem * 100).toFixed(0)}%`
						});
					}
					if (sVis > 0.45) {
						const samePalette =
							srcRec.dominantPalette && srcRec.dominantPalette === dstRec.dominantPalette;
						visList.push({
							targetKey: dstKey,
							score: sVis,
							reason: samePalette
								? `CLIP visual twin · matching ${srcRec.dominantPalette} palette`
								: `CLIP visual match ${(sVis * 100).toFixed(0)}%`
						});
					}
					if (sSon > 0.72) {
						const bpmDelta =
							srcRec.bpm && dstRec.bpm ? `Δ${Math.abs(Math.round(srcRec.bpm - dstRec.bpm))} BPM` : 'pacing match';
						sonList.push({
							targetKey: dstKey,
							score: sSon,
							reason: `Sonic/pacing flow (${bpmDelta}, ${dstRec.energyBand ?? 'mid'} energy)`
						});
					}

					// Blended continuity score across available modalities
					let weightSum = 0;
					let total = 0;
					if (sSem > 0) {
						total += sSem * 0.42;
						weightSum += 0.42;
					}
					if (sVis > 0) {
						total += sVis * 0.35;
						weightSum += 0.35;
					}
					if (sSon > 0) {
						total += sSon * 0.23;
						weightSum += 0.23;
					}
					if (weightSum > 0) {
						const blended = total / weightSum;
						if (blended > 0.55) {
							const bits: string[] = [];
							if (sVis > 0.65) bits.push(`visual ${(sVis * 100).toFixed(0)}%`);
							if (sSem > 0.65) bits.push(`semantic ${(sSem * 100).toFixed(0)}%`);
							if (sSon > 0.8) bits.push(`sonic ${(sSon * 100).toFixed(0)}%`);
							blendList.push({
								targetKey: dstKey,
								score: blended,
								reason: bits.length > 0 ? bits.join(' · ') : `Multi-modal match ${(blended * 100).toFixed(0)}%`
							});
						}
					}
				}

				const topSem = pushTopEdges(srcKey, 'semantic', semList, 0.5);
				const topVis = pushTopEdges(srcKey, 'visual', visList, 0.6);
				pushTopEdges(srcKey, 'sonic', sonList, 0.8);
				pushTopEdges(srcKey, 'blended', blendList, 0.62);

				semanticTopMap.set(
					srcKey,
					topSem.slice(0, 2).map((x) => ({ targetKey: x.targetKey, score: x.score }))
				);
				visualTopMap.set(
					srcKey,
					topVis.slice(0, 2).map((x) => ({ targetKey: x.targetKey, score: x.score }))
				);
			}

			similarityEdgesWritten = store.replaceAllSimilarityEdges(edgesToSave);
		}

		// 3. Upgrade SIGNAL chunks to the same 384-dim neural space + Project Catalog into SIGNAL Ontology Graph
		let signalChunksUpgraded = 0;
		let signalEntitiesProjected = 0;
		let signalRelationshipsLinked = 0;

		if (options.signalDb) {
			if (upgradeSignal) {
				const embedder = createDesktopSignalEmbedder(options.modelOptions);
				const reembedRes = await reembedSignalChunks(options.signalDb, embedder, {
					targetModelId: NEURAL_TEXT_MODEL_ID,
					limit: 1000
				}).catch(() => ({ upgradedCount: 0, skippedCount: 0, modelId: 'hash_ngram_v1' }));
				signalChunksUpgraded = reembedRes.upgradedCount;
			}

			if (projectOntology) {
				const projectedWorkIds = new Map<string, string>();
				const seenCreators = new Set<string>();
				const seenTools = new Set<string>();
				const seenGenres = new Set<string>();
				const seenShows = new Set<string>();

				for (const rec of workItems) {
					const creatorName = (rec.creatorName || '').trim();
					const workTitle = (rec.title || '').trim();
					if (!workTitle) continue;

					// Project Work node
					const workNode = await upsertEntity(options.signalDb, {
						entityType: 'work',
						canonicalName: workTitle,
						entitySubtype: rec.kind,
						summary:
							rec.oneLinePitch ||
							rec.description.slice(0, 220) ||
							`${rec.kind} by ${creatorName || 'Unknown Creator'}`,
						aliases: [rec.itemKey, ...(rec.contentDid ? [rec.contentDid] : [])],
						metadata: {
							itemKey: rec.itemKey,
							contentDid: rec.contentDid,
							sha256: rec.sha256,
							creatorName,
							bpm: rec.bpm,
							energyBand: rec.energyBand,
							visualTone: rec.visualTone,
							dominantPalette: rec.dominantPalette,
							explicitFlag: rec.explicitFlag,
							transcriptLanguage: rec.transcriptLanguage,
							transcriptWordCount: rec.transcriptWordCount,
							contactSheetPath: rec.contactSheetPath,
							idealShowSlots: rec.idealShowSlots,
							primarySourceType: rec.primarySourceType
						}
					});
					projectedWorkIds.set(rec.itemKey, workNode.id);
					signalEntitiesProjected += 1;

					// Project Creator node + CREATED edge
					if (creatorName && creatorName.toLowerCase() !== 'unknown' && creatorName.toLowerCase() !== 'unknown creator') {
						const creatorNode = await upsertEntity(options.signalDb, {
							entityType: 'creator',
							canonicalName: creatorName,
							entitySubtype: 'showrunner-creator',
							aliases: [rec.handle ?? ''].filter(Boolean),
							metadata: {
								primaryHandle: rec.handle,
								primaryPlatform: rec.platform,
								catalogSource: rec.primarySourceType
							}
						});
						if (!seenCreators.has(creatorNode.id)) {
							seenCreators.add(creatorNode.id);
							signalEntitiesProjected += 1;
						}
						await linkOntologyRelationship(options.signalDb, {
							sourceEntityId: creatorNode.id,
							targetEntityId: workNode.id,
							relationshipType: 'CREATED',
							context: `${creatorName} created "${workTitle}" (${rec.genre}, ${rec.visualTone ?? 'catalog'})`,
							confidence: 0.95
						});
						signalRelationshipsLinked += 1;

						// Auto-detected AI Tools + MADE_WITH edges
						const tools = detectMentionedAiTools(rec);
						for (const tool of tools) {
							const toolNode = await upsertEntity(options.signalDb, {
								entityType: 'tool',
								canonicalName: tool,
								entitySubtype: 'creative-ai-tool'
							});
							if (!seenTools.has(toolNode.id)) {
								seenTools.add(toolNode.id);
								signalEntitiesProjected += 1;
							}
							await linkOntologyRelationship(options.signalDb, {
								sourceEntityId: workNode.id,
								targetEntityId: toolNode.id,
								relationshipType: 'MADE_WITH',
								context: `Detected ${tool} in catalog metadata/lyrics for "${workTitle}"`,
								confidence: 0.85
							});
							await linkOntologyRelationship(options.signalDb, {
								sourceEntityId: creatorNode.id,
								targetEntityId: toolNode.id,
								relationshipType: 'USES_TOOL',
								context: `${creatorName} uses ${tool} (observed on "${workTitle}")`,
								confidence: 0.82
							});
							signalRelationshipsLinked += 2;
						}
					}

					// Genre node + BELONGS_TO_GENRE edge
					const genreClean = (rec.genre || '').trim();
					if (genreClean && genreClean.toLowerCase() !== 'music_video') {
						const genreNode = await upsertEntity(options.signalDb, {
							entityType: 'genre',
							canonicalName: genreClean,
							entitySubtype: 'catalog-genre'
						});
						if (!seenGenres.has(genreNode.id)) {
							seenGenres.add(genreNode.id);
							signalEntitiesProjected += 1;
						}
						await linkOntologyRelationship(options.signalDb, {
							sourceEntityId: workNode.id,
							targetEntityId: genreNode.id,
							relationshipType: 'BELONGS_TO_GENRE',
							context: `Catalog genre ${genreClean}`,
							confidence: 0.9
						});
						signalRelationshipsLinked += 1;
					}

					// Prior broadcast episodes -> Show nodes + FEATURED_IN edges
					for (const ep of rec.priorEpisodes.slice(0, 6)) {
						const epName = ep.trim();
						if (!epName) continue;
						const showNode = await upsertEntity(options.signalDb, {
							entityType: 'show',
							canonicalName: epName,
							entitySubtype: 'broadcast-episode'
						});
						if (!seenShows.has(showNode.id)) {
							seenShows.add(showNode.id);
							signalEntitiesProjected += 1;
						}
						await linkOntologyRelationship(options.signalDb, {
							sourceEntityId: workNode.id,
							targetEntityId: showNode.id,
							relationshipType: 'FEATURED_IN',
							context: `Aired in ${epName}`,
							confidence: 0.96
						});
						signalRelationshipsLinked += 1;
					}
				}

				// Link strongest visual & semantic similarity twins in SIGNAL ontology graph too!
				for (const [srcKey, twins] of visualTopMap.entries()) {
					const srcEntityId = projectedWorkIds.get(srcKey);
					if (!srcEntityId) continue;
					for (const twin of twins) {
						if (twin.score < 0.68) continue;
						const dstEntityId = projectedWorkIds.get(twin.targetKey);
						if (!dstEntityId) continue;
						await linkOntologyRelationship(options.signalDb, {
							sourceEntityId: srcEntityId,
							targetEntityId: dstEntityId,
							relationshipType: 'VISUALLY_SIMILAR_TO',
							context: `CLIP keyframe similarity ${(twin.score * 100).toFixed(0)}%`,
							confidence: Number(twin.score.toFixed(2))
						});
						signalRelationshipsLinked += 1;
					}
				}
				for (const [srcKey, twins] of semanticTopMap.entries()) {
					const srcEntityId = projectedWorkIds.get(srcKey);
					if (!srcEntityId) continue;
					for (const twin of twins) {
						if (twin.score < 0.82) continue;
						const dstEntityId = projectedWorkIds.get(twin.targetKey);
						if (!dstEntityId) continue;
						await linkOntologyRelationship(options.signalDb, {
							sourceEntityId: srcEntityId,
							targetEntityId: dstEntityId,
							relationshipType: 'SEMANTICALLY_SIMILAR_TO',
							context: `Multilingual neural similarity ${(twin.score * 100).toFixed(0)}%`,
							confidence: Number(twin.score.toFixed(2))
						});
						signalRelationshipsLinked += 1;
					}
				}
			}
		}

		return {
			ok: true,
			catalogTotal: allItems.length,
			textEmbedded,
			textSkippedCached,
			visualEmbedded,
			visualSkippedCached,
			sonicEmbedded,
			similarityEdgesWritten,
			signalChunksUpgraded,
			signalEntitiesProjected,
			signalRelationshipsLinked,
			embeddingStats: store.getEmbeddingStats(),
			modelStatus: getLocalOnnxModelStatus(options.modelOptions?.modelDir),
			elapsedMs: Date.now() - t0
		};
	} finally {
		store.close();
	}
}

export interface UnifiedKnowledgeSearchOptions {
	artifactRoot: string;
	signalDb?: SignalDatabase | null;
	query: string;
	limit?: number;
	includeVisualSearch?: boolean;
	includeSignalSearch?: boolean;
	rerank?: boolean;
	onlyShowrunnerCloud?: boolean;
	kind?: 'clip' | 'bumper';
	energyBand?: string;
	visualTone?: string;
	dominantPalette?: string;
	explicitFlag?: ExplicitFlag;
	language?: string;
	idealShowSlot?: IdealShowSlot;
	bpmMin?: number;
	bpmMax?: number;
	modelOptions?: LocalModelRuntimeOptions;
}

export interface UnifiedVideoHit {
	itemKey: string;
	localCatalogId: string | null;
	contentDid: string | null;
	sha256: string | null;
	title: string;
	creatorName: string;
	kind: 'clip' | 'bumper';
	durationSeconds: number | null;
	bpm: number | null;
	energyBand: string | null;
	visualTone: string | null;
	dominantPalette: string | null;
	explicitFlag: ExplicitFlag;
	transcriptLanguage: string | null;
	transcriptWordCount: number;
	oneLinePitch: string | null;
	hookQuote: string | null;
	idealShowSlots: IdealShowSlot[];
	recommendedTransitionsOut: string[];
	contactSheetPath: string | null;
	signalDossierSlug: string | null;
	detectedTools: string[];
	scores: {
		final: number;
		rrf: number;
		semanticVector: number;
		visualClip: number;
		lexicalRank: number | null;
		graphBoost: number;
		reranker: number | null;
	};
	matchReasons: string[];
}

export interface UnifiedKnowledgeSearchResult {
	ok: true;
	query: string;
	modelsUsed: {
		textEmbedding: string;
		visualSearch: string | null;
		reranker: string | null;
	};
	totalCatalogCandidates: number;
	videoHits: UnifiedVideoHit[];
	signalDossierHits: HybridSearchHit[];
	connectedEntities: Array<{
		id: string;
		canonicalName: string;
		entityType: string;
		summary: string;
	}>;
	elapsedMs: number;
}

/**
 * 4-Way Multimodal Hybrid RRF + SIGNAL Ontology Graph Expansion + Local Cross-Encoder Reranker.
 * Searches across Catalog Metadata, Whisper Lyrics, CLIP Keyframes, and SIGNAL Research Dossiers in one call!
 */
export async function unifiedKnowledgeSearch(
	options: UnifiedKnowledgeSearchOptions
): Promise<UnifiedKnowledgeSearchResult> {
	const t0 = Date.now();
	const query = options.query.trim();
	const limit = Math.max(1, Math.min(40, options.limit ?? 12));
	const includeVisual = options.includeVisualSearch !== false;
	const includeSignal = options.includeSignalSearch !== false;
	const useRerank = options.rerank !== false;

	const store = new CatalogIntelligenceStore(catalogIntelligenceDbPath(options.artifactRoot));
	try {
		const allItems = store.listAll();

		// Structured pre-filter
		const eligible = allItems.filter((r) => {
			if (options.onlyShowrunnerCloud) {
				const isSr =
					r.primarySourceType === 'showrunner' || r.sourceIds.some((s) => s.startsWith('showrunner:'));
				if (!isSr) return false;
			}
			if (options.kind && r.kind !== options.kind) return false;
			if (options.energyBand && r.energyBand !== options.energyBand) return false;
			if (options.visualTone && r.visualTone !== options.visualTone) return false;
			if (options.dominantPalette && r.dominantPalette !== options.dominantPalette) return false;
			if (options.explicitFlag && r.explicitFlag !== options.explicitFlag) return false;
			if (options.language && r.transcriptLanguage?.toLowerCase() !== options.language.toLowerCase()) return false;
			if (options.idealShowSlot && !r.idealShowSlots.includes(options.idealShowSlot)) return false;
			if (options.bpmMin !== undefined && (r.bpm === null || r.bpm < options.bpmMin)) return false;
			if (options.bpmMax !== undefined && (r.bpm === null || r.bpm > options.bpmMax)) return false;
			return true;
		});
		const eligibleByKey = new Map(eligible.map((r) => [r.itemKey, r]));

		// Run all retrieval legs in parallel!
		const [textQueryEmb, visualQueryEmb, signalRes] = await Promise.all([
			query ? embedTextLocal(query, 'query', options.modelOptions) : Promise.resolve(null),
			query && includeVisual ? embedVisualQueryLocal(query, options.modelOptions) : Promise.resolve(null),
			query && includeSignal && options.signalDb
				? (async () => {
						const embedder = createDesktopSignalEmbedder(options.modelOptions);
						const qTokens = query
							.toLowerCase()
							.replace(/[^\p{L}\p{N}_]+/gu, ' ')
							.split(/\s+/)
							.filter((t) => t.length >= 3)
							.slice(0, 8);
						const chunksPromise = hybridSearchChunks(options.signalDb!, query, { limit: 10, embedder }).catch(
							() => []
						);
						// Direct parameterized SQL search over ALL SIGNAL entities (never truncated at 300 rows)
						let matchedRows: Array<Record<string, unknown>> = [];
						if (qTokens.length > 0) {
							const clauses = qTokens
								.map(
									() =>
										`(LOWER(canonical_name) LIKE ? OR LOWER(aliases_json) LIKE ? OR LOWER(summary) LIKE ?)`
								)
								.join(' OR ');
							const binds: string[] = [];
							for (const tok of qTokens) {
								const pat = `%${tok}%`;
								binds.push(pat, pat, pat);
							}
							const res = await options.signalDb!
								.prepare(`SELECT * FROM research_entities WHERE ${clauses} LIMIT 80`)
								.bind(...binds)
								.all<Record<string, unknown>>()
								.catch(() => ({ results: [] as Array<Record<string, unknown>> }));
							matchedRows = res.results;
						}
						const parseEntityRow = (row: Record<string, unknown>) => ({
							id: String(row.id ?? ''),
							canonicalName: String(row.canonical_name ?? ''),
							normalizedName: String(row.normalized_name ?? ''),
							entityType: String(row.entity_type ?? 'work') as SignalEntityNode['entityType'],
							entitySubtype: String(row.entity_subtype ?? ''),
							summary: String(row.summary ?? ''),
							aliases: (() => {
								try {
									return JSON.parse(String(row.aliases_json ?? '[]')) as string[];
								} catch {
									return [];
								}
							})(),
							metadata: (() => {
								try {
									return JSON.parse(String(row.metadata_json ?? '{}')) as Record<string, unknown>;
								} catch {
									return {};
								}
							})(),
							updatedAt: String(row.updated_at ?? '')
						});

						const scoredEnts = matchedRows
							.map(parseEntityRow)
							.map((ent) => {
								const nameLow = ent.canonicalName.toLowerCase();
								const aliasLow = ent.aliases.join(' ').toLowerCase();
								const sumLow = ent.summary.toLowerCase();
								let hits = 0;
								for (const tok of qTokens) {
									if (nameLow.includes(tok) || aliasLow.includes(tok)) hits += 3;
									else if (sumLow.includes(tok)) hits += 1;
								}
								return { ent, hits };
							})
							.filter((s) => s.hits >= (qTokens.length >= 3 ? 2 : 1))
							.sort((a, b) => b.hits - a.hits);

						const matched = scoredEnts.slice(0, 12).map((s) => s.ent);
						const matchedIds = new Set(matched.map((e) => e.id));
						const expanded = [...matched];
						if (matched.length > 0) {
							const placeholders = matched.map(() => '?').join(',');
							const hopRows = await options.signalDb!
								.prepare(
									`SELECT DISTINCT e.*
									 FROM research_relationships r
									 JOIN research_entities e
									   ON (r.source_entity_id IN (${placeholders}) AND e.id = r.target_entity_id)
									   OR (r.target_entity_id IN (${placeholders}) AND e.id = r.source_entity_id)
									 LIMIT 20`
								)
								.bind(...matched.map((e) => e.id), ...matched.map((e) => e.id))
								.all<Record<string, unknown>>()
								.catch(() => ({ results: [] as Array<Record<string, unknown>> }));
							for (const row of hopRows.results) {
								const parsed = parseEntityRow(row);
								if (!parsed.id || matchedIds.has(parsed.id)) continue;
								matchedIds.add(parsed.id);
								expanded.push(parsed);
							}
						}
						const chunks = await chunksPromise;
						return { chunks, entities: expanded };
					})()
				: Promise.resolve({ chunks: [] as HybridSearchHit[], entities: [] as SignalEntityNode[] })
		]);

		// Leg 1: FTS5 BM25
		const lexRankMap = new Map<string, number>();
		if (query) {
			for (const hit of store.searchFtsRanked(query, 80)) {
				if (eligibleByKey.has(hit.itemKey)) {
					lexRankMap.set(hit.itemKey, hit.rank);
				}
			}
		}

		// Leg 2: Dense 384-dim Multilingual Neural Text Cosine
		const semScores = new Map<string, number>();
		const semRankMap = new Map<string, number>();
		if (textQueryEmb) {
			const storedText = store.listEmbeddings('text_neural');
			const scored: Array<{ itemKey: string; score: number }> = [];
			for (const row of storedText) {
				if (!eligibleByKey.has(row.itemKey)) continue;
				if (row.modelId !== textQueryEmb.modelId) continue;
				const vec = bufferToFloat32(row.vectorBlob);
				if (vec.length !== textQueryEmb.vector.length) continue;
				const s = dotSimilarity(textQueryEmb.vector, vec);
				semScores.set(row.itemKey, s);
				scored.push({ itemKey: row.itemKey, score: s });
			}
			scored.sort((a, b) => b.score - a.score);
			scored.forEach((s, i) => {
				if (s.score > 0.25) semRankMap.set(s.itemKey, i + 1);
			});
		}

		// Leg 3: Multimodal 512-dim CLIP Visual Text-to-Image Cosine
		const visScores = new Map<string, number>();
		const visRankMap = new Map<string, number>();
		if (visualQueryEmb) {
			const storedVis = store.listEmbeddings('visual_clip');
			const scored: Array<{ itemKey: string; score: number }> = [];
			for (const row of storedVis) {
				if (!eligibleByKey.has(row.itemKey)) continue;
				const vec = bufferToFloat32(row.vectorBlob);
				if (vec.length !== visualQueryEmb.vector.length) continue;
				const s = dotSimilarity(visualQueryEmb.vector, vec);
				visScores.set(row.itemKey, s);
				scored.push({ itemKey: row.itemKey, score: s });
			}
			scored.sort((a, b) => b.score - a.score);
			scored.forEach((s, i) => {
				if (s.score > 0.16) visRankMap.set(s.itemKey, i + 1);
			});
		}

		// Leg 4: SIGNAL Ontology 1-2 Hop Graph Proximity Boost
		const graphBoostMap = new Map<string, { boost: number; reason: string }>();
		const connectedEntities = signalRes.entities.slice(0, 12).map((n) => ({
			id: n.id,
			canonicalName: n.canonicalName,
			entityType: n.entityType,
			summary: n.summary
		}));
		if (signalRes.entities.length > 0) {
			const matchedNames = new Set(signalRes.entities.map((n) => n.canonicalName.toLowerCase()));
			const matchedWorkKeys = new Set<string>();
			for (const node of signalRes.entities) {
				const metaKey = typeof node.metadata?.itemKey === 'string' ? node.metadata.itemKey : null;
				if (metaKey) matchedWorkKeys.add(metaKey);
				for (const alias of node.aliases) {
					if (eligibleByKey.has(alias)) matchedWorkKeys.add(alias);
				}
			}
			for (const rec of eligible) {
				if (matchedWorkKeys.has(rec.itemKey)) {
					graphBoostMap.set(rec.itemKey, { boost: 0.018, reason: 'Direct SIGNAL graph match' });
				} else if (matchedNames.has(rec.creatorName.toLowerCase())) {
					graphBoostMap.set(rec.itemKey, {
						boost: 0.012,
						reason: `Creator linked in SIGNAL graph (${rec.creatorName})`
					});
				} else {
					const tools = detectMentionedAiTools(rec);
					const matchedTool = tools.find((t) => matchedNames.has(t.toLowerCase()));
					if (matchedTool) {
						graphBoostMap.set(rec.itemKey, {
							boost: 0.01,
							reason: `Graph tool edge: ${matchedTool}`
						});
					}
				}
			}
		}

		// Weighted Reciprocal Rank Fusion (k = 60)
		const K = 60;
		const fusedCandidates: Array<{
			rec: DeepCatalogRecord;
			rrf: number;
			sem: number;
			vis: number;
			lexRank: number | null;
			graphBoost: number;
			reasons: string[];
		}> = [];

		for (const rec of eligible) {
			const lRank = lexRankMap.get(rec.itemKey) ?? null;
			const sRank = semRankMap.get(rec.itemKey) ?? null;
			const vRank = visRankMap.get(rec.itemKey) ?? null;
			const gEntry = graphBoostMap.get(rec.itemKey);

			if (query && lRank === null && sRank === null && vRank === null && !gEntry) {
				continue;
			}

			const rrf =
				(lRank ? 1.15 / (K + lRank) : 0) +
				(sRank ? 1.35 / (K + sRank) : 0) +
				(vRank ? 0.9 / (K + vRank) : 0) +
				(gEntry?.boost ?? 0);

			const reasons: string[] = [];
			if (lRank && lRank <= 15) reasons.push(`Exact lexical/lyric rank #${lRank}`);
			if (sRank && sRank <= 15) {
				reasons.push(`Semantic meaning ${Math.round((semScores.get(rec.itemKey) ?? 0) * 100)}%`);
			}
			if (vRank && vRank <= 15) {
				reasons.push(`CLIP visual keyframe ${Math.round((visScores.get(rec.itemKey) ?? 0) * 100)}%`);
			}
			if (gEntry) reasons.push(gEntry.reason);

			fusedCandidates.push({
				rec,
				rrf,
				sem: semScores.get(rec.itemKey) ?? 0,
				vis: visScores.get(rec.itemKey) ?? 0,
				lexRank: lRank,
				graphBoost: gEntry?.boost ?? 0,
				reasons
			});
		}

		fusedCandidates.sort((a, b) => b.rrf - a.rrf);

		// Stage 2: Local ONNX Cross-Encoder Reranking on top 25 candidates!
		const rerankPool = fusedCandidates.slice(0, Math.max(limit, 25));
		let rerankerModelUsed: string | null = null;
		let rerankScores: number[] | null = null;
		if (query && useRerank && rerankPool.length > 0) {
			const passages = rerankPool.map((c) => buildCatalogSemanticDocument(c.rec));
			const rr = await rerankPairsLocal(query, passages, options.modelOptions);
			rerankerModelUsed = rr.modelId;
			rerankScores = rr.scores;
		}

		const maxRrf = Math.max(0.001, rerankPool[0]?.rrf ?? 0.001);
		const rankedHits: UnifiedVideoHit[] = rerankPool.map((c, idx) => {
			const normRrf = c.rrf / maxRrf;
			const rrScore = rerankScores ? (rerankScores[idx] ?? null) : null;
			const finalScore =
				rrScore !== null
					? normRrf * 0.55 + rrScore * 0.45
					: normRrf;
			if (rrScore !== null && rrScore >= 0.5) {
				c.reasons.unshift(`Cross-encoder relevance ${(rrScore * 100).toFixed(0)}%`);
			}
			return {
				itemKey: c.rec.itemKey,
				localCatalogId: c.rec.localCatalogId,
				contentDid: c.rec.contentDid,
				sha256: c.rec.sha256,
				title: c.rec.title,
				creatorName: c.rec.creatorName,
				kind: c.rec.kind,
				durationSeconds: c.rec.durationSeconds,
				bpm: c.rec.bpm,
				energyBand: c.rec.energyBand,
				visualTone: c.rec.visualTone,
				dominantPalette: c.rec.dominantPalette,
				explicitFlag: c.rec.explicitFlag,
				transcriptLanguage: c.rec.transcriptLanguage,
				transcriptWordCount: c.rec.transcriptWordCount,
				oneLinePitch: c.rec.oneLinePitch,
				hookQuote: c.rec.hookQuote,
				idealShowSlots: c.rec.idealShowSlots,
				recommendedTransitionsOut: c.rec.recommendedTransitionsOut,
				contactSheetPath: c.rec.contactSheetPath,
				signalDossierSlug: c.rec.signalDossierSlug,
				detectedTools: detectMentionedAiTools(c.rec),
				scores: {
					final: Number(finalScore.toFixed(4)),
					rrf: Number(c.rrf.toFixed(5)),
					semanticVector: Number(c.sem.toFixed(4)),
					visualClip: Number(c.vis.toFixed(4)),
					lexicalRank: c.lexRank,
					graphBoost: Number(c.graphBoost.toFixed(4)),
					reranker: rrScore !== null ? Number(rrScore.toFixed(4)) : null
				},
				matchReasons: c.reasons.slice(0, 4)
			};
		});

		rankedHits.sort((a, b) => b.scores.final - a.scores.final);

		return {
			ok: true,
			query,
			modelsUsed: {
				textEmbedding: textQueryEmb?.modelId ?? 'none',
				visualSearch: visualQueryEmb?.modelId ?? null,
				reranker: rerankerModelUsed
			},
			totalCatalogCandidates: eligible.length,
			videoHits: rankedHits.slice(0, limit),
			signalDossierHits: signalRes.chunks.slice(0, 8),
			connectedEntities,
			elapsedMs: Date.now() - t0
		};
	} finally {
		store.close();
	}
}

export interface FindRelatedResult {
	ok: true;
	anchorVideo: {
		itemKey: string;
		title: string;
		creatorName: string;
		bpm: number | null;
		energyBand: string | null;
		visualTone: string | null;
		dominantPalette: string | null;
		idealShowSlots: IdealShowSlot[];
	} | null;
	visuallySimilarClips: Array<{
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		score: number;
		reason: string;
		visualTone: string | null;
		dominantPalette: string | null;
		bpm: number | null;
	}>;
	semanticallyRelatedClips: Array<{
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		score: number;
		reason: string;
		oneLinePitch: string | null;
	}>;
	sonicFlowMatches: Array<{
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		score: number;
		reason: string;
		bpm: number | null;
		energyBand: string | null;
		recommendedTransitionsOut: string[];
	}>;
	blendedNextClips: Array<{
		itemKey: string;
		localCatalogId: string | null;
		contentDid: string | null;
		title: string;
		creatorName: string;
		score: number;
		reason: string;
	}>;
	signalEntityCard: EntityKnowledgeCard | null;
	signalGraphNeighbors: Array<{
		relationshipType: string;
		direction: 'outbound' | 'inbound';
		targetName: string;
		targetType: string;
		context: string;
		confidence: number;
	}>;
}

/**
 * Traverse multi-modal similarity edges (visual, semantic, sonic, blended) + SIGNAL 2-hop ontology
 * relationships for any video, contentDid, or creator name.
 */
export async function findRelatedAcrossGraph(options: {
	artifactRoot: string;
	signalDb?: SignalDatabase | null;
	itemKeyOrDid?: string;
	creatorName?: string;
	limit?: number;
}): Promise<FindRelatedResult> {
	const limit = Math.max(1, Math.min(20, options.limit ?? 8));
	const store = new CatalogIntelligenceStore(catalogIntelligenceDbPath(options.artifactRoot));
	try {
		const anchor = options.itemKeyOrDid ? store.getByIdOrKey(options.itemKeyOrDid) : null;
		const visNeighbors = anchor
			? store.getSimilarityNeighbors(anchor.itemKey, { edgeType: 'visual', limit })
			: [];
		const semNeighbors = anchor
			? store.getSimilarityNeighbors(anchor.itemKey, { edgeType: 'semantic', limit })
			: [];
		const sonNeighbors = anchor
			? store.getSimilarityNeighbors(anchor.itemKey, { edgeType: 'sonic', limit })
			: [];
		const blendNeighbors = anchor
			? store.getSimilarityNeighbors(anchor.itemKey, { edgeType: 'blended', limit })
			: [];

		let signalEntityCard: EntityKnowledgeCard | null = null;
		const signalGraphNeighbors: FindRelatedResult['signalGraphNeighbors'] = [];

		if (options.signalDb) {
			const creatorTarget = options.creatorName?.trim() || anchor?.creatorName?.trim() || '';
			const workEntityId = anchor ? entityIdFor('work', anchor.title) : null;
			const creatorEntityId = creatorTarget ? entityIdFor('creator', creatorTarget) : null;

			if (creatorEntityId) {
				signalEntityCard = await getEntityKnowledgeCard(options.signalDb, creatorEntityId).catch(() => null);
			}
			const rootId = workEntityId ?? creatorEntityId;
			if (rootId) {
				// Direct indexed 1-hop + 2-hop SQL traversal (scales cleanly past 100k+ entities without limit truncation)
				const hop1Rows = await options.signalDb
					.prepare(
						`SELECT r.source_entity_id, r.target_entity_id, r.relationship_type, r.context, r.confidence,
						        s.canonical_name AS src_name, s.entity_type AS src_type,
						        t.canonical_name AS tgt_name, t.entity_type AS tgt_type
						 FROM research_relationships r
						 JOIN research_entities s ON s.id = r.source_entity_id
						 JOIN research_entities t ON t.id = r.target_entity_id
						 WHERE r.source_entity_id = ? OR r.target_entity_id = ?
						 ORDER BY r.confidence DESC
						 LIMIT 25`
					)
					.bind(rootId, rootId)
					.all<Record<string, unknown>>()
					.catch(() => ({ results: [] as Array<Record<string, unknown>> }));

				const seenEdge = new Set<string>();
				const hop1Peers: string[] = [];
				for (const r of hop1Rows.results) {
					const outbound = String(r.source_entity_id) === rootId;
					const peerId = String(outbound ? r.target_entity_id : r.source_entity_id);
					const peerName = String(outbound ? r.tgt_name : r.src_name);
					const peerType = String(outbound ? r.tgt_type : r.src_type);
					const relType = String(r.relationship_type);
					const sig = `${relType}:${peerId}`;
					if (seenEdge.has(sig)) continue;
					seenEdge.add(sig);
					hop1Peers.push(peerId);
					signalGraphNeighbors.push({
						relationshipType: relType,
						direction: outbound ? 'outbound' : 'inbound',
						targetName: peerName,
						targetType: peerType,
						context: String(r.context ?? ''),
						confidence: Number(r.confidence ?? 0.85)
					});
				}

				if (hop1Peers.length > 0 && signalGraphNeighbors.length < 20) {
					const limitedPeers = hop1Peers.slice(0, 6);
					const ph = limitedPeers.map(() => '?').join(',');
					const hop2Rows = await options.signalDb
						.prepare(
							`SELECT r.source_entity_id, r.target_entity_id, r.relationship_type, r.context, r.confidence,
							        s.canonical_name AS src_name, s.entity_type AS src_type,
							        t.canonical_name AS tgt_name, t.entity_type AS tgt_type
							 FROM research_relationships r
							 JOIN research_entities s ON s.id = r.source_entity_id
							 JOIN research_entities t ON t.id = r.target_entity_id
							 WHERE (r.source_entity_id IN (${ph}) OR r.target_entity_id IN (${ph}))
							   AND r.source_entity_id != ? AND r.target_entity_id != ?
							 ORDER BY r.confidence DESC
							 LIMIT 15`
						)
						.bind(...limitedPeers, ...limitedPeers, rootId, rootId)
						.all<Record<string, unknown>>()
						.catch(() => ({ results: [] as Array<Record<string, unknown>> }));

					const peerSet = new Set(limitedPeers);
					for (const r of hop2Rows.results) {
						if (signalGraphNeighbors.length >= 20) break;
						const outbound = peerSet.has(String(r.source_entity_id));
						const peerId = String(outbound ? r.target_entity_id : r.source_entity_id);
						const peerName = String(outbound ? r.tgt_name : r.src_name);
						const peerType = String(outbound ? r.tgt_type : r.src_type);
						const relType = String(r.relationship_type);
						const sig = `${relType}:${peerId}`;
						if (seenEdge.has(sig)) continue;
						seenEdge.add(sig);
						signalGraphNeighbors.push({
							relationshipType: relType,
							direction: outbound ? 'outbound' : 'inbound',
							targetName: peerName,
							targetType: peerType,
							context: String(r.context ?? ''),
							confidence: Number(r.confidence ?? 0.8)
						});
					}
				}
			}
		}

		return {
			ok: true,
			anchorVideo: anchor
				? {
						itemKey: anchor.itemKey,
						title: anchor.title,
						creatorName: anchor.creatorName,
						bpm: anchor.bpm,
						energyBand: anchor.energyBand,
						visualTone: anchor.visualTone,
						dominantPalette: anchor.dominantPalette,
						idealShowSlots: anchor.idealShowSlots
					}
				: null,
			visuallySimilarClips: visNeighbors.map((n) => ({
				itemKey: n.target.itemKey,
				localCatalogId: n.target.localCatalogId,
				contentDid: n.target.contentDid,
				title: n.target.title,
				creatorName: n.target.creatorName,
				score: n.score,
				reason: n.reason,
				visualTone: n.target.visualTone,
				dominantPalette: n.target.dominantPalette,
				bpm: n.target.bpm
			})),
			semanticallyRelatedClips: semNeighbors.map((n) => ({
				itemKey: n.target.itemKey,
				localCatalogId: n.target.localCatalogId,
				contentDid: n.target.contentDid,
				title: n.target.title,
				creatorName: n.target.creatorName,
				score: n.score,
				reason: n.reason,
				oneLinePitch: n.target.oneLinePitch
			})),
			sonicFlowMatches: sonNeighbors.map((n) => ({
				itemKey: n.target.itemKey,
				localCatalogId: n.target.localCatalogId,
				contentDid: n.target.contentDid,
				title: n.target.title,
				creatorName: n.target.creatorName,
				score: n.score,
				reason: n.reason,
				bpm: n.target.bpm,
				energyBand: n.target.energyBand,
				recommendedTransitionsOut: n.target.recommendedTransitionsOut
			})),
			blendedNextClips: blendNeighbors.map((n) => ({
				itemKey: n.target.itemKey,
				localCatalogId: n.target.localCatalogId,
				contentDid: n.target.contentDid,
				title: n.target.title,
				creatorName: n.target.creatorName,
				score: n.score,
				reason: n.reason
			})),
			signalEntityCard,
			signalGraphNeighbors
		};
	} finally {
		store.close();
	}
}

export interface SignalCreatorGap {
	creatorName: string;
	normalizedKey: string;
	handles: string[];
	showrunnerVideoCount: number;
	totalVideoCount: number;
	deepAnalyzedCount: number;
	totalBroadcastAirings: number;
	totalTranscriptWords: number;
	languages: string[];
	detectedTools: string[];
	sampleTitles: string[];
	signalStatus: 'unresearched' | 'topic_queued' | 'researched';
	signalDocSlug: string | null;
	signalTopicId: string | null;
	priorityScore: number;
	rationale: string;
}

export interface DiscoverSignalGapsResult {
	ok: true;
	totalCreatorsEvaluated: number;
	unresearchedCount: number;
	alreadyQueuedCount: number;
	researchedCount: number;
	queuedNowCount: number;
	queuedTopicIds: string[];
	gaps: SignalCreatorGap[];
}

/**
 * Closed-Loop Catalog -> SIGNAL Research Gap Discovery & Queueing:
 * Finds prolific/high-signal Showrunner creators in catalog-intelligence.db who have 0 SIGNAL dossiers,
 * ranks them by programming impact, and optionally creates open `research_topics` in signal.sqlite.
 */
export async function discoverSignalResearchGaps(options: {
	artifactRoot: string;
	signalDb: SignalDatabase;
	onlyShowrunnerCloud?: boolean;
	onlyUnresearched?: boolean;
	minVideos?: number;
	limit?: number;
	queueTopN?: number;
}): Promise<DiscoverSignalGapsResult> {
	const limit = Math.max(1, Math.min(100, options.limit ?? 25));
	const minVideos = Math.max(1, options.minVideos ?? 1);
	const queueTopN = Math.max(0, Math.min(25, options.queueTopN ?? 0));

	const store = new CatalogIntelligenceStore(catalogIntelligenceDbPath(options.artifactRoot));
	try {
		const items = store.listAll();

		// Load existing SIGNAL research documents & topics
		const [docRows, topicRows] = await Promise.all([
			options.signalDb
				.prepare(`SELECT doc_slug, subject_key, research_status FROM research_documents`)
				.all<{ doc_slug: string; subject_key: string; research_status: string }>(),
			options.signalDb
				.prepare(`SELECT id, subject, subject_normalized, status FROM research_topics WHERE status != 'cancelled'`)
				.all<{ id: string; subject: string; subject_normalized: string; status: string }>()
		]);

		const docByKey = new Map<string, string>();
		for (const d of docRows.results) {
			const norm = normalizeSubjectKey(d.subject_key || d.doc_slug);
			if (norm) docByKey.set(norm, d.doc_slug);
		}
		const topicByKey = new Map<string, string>();
		for (const t of topicRows.results) {
			const norm = normalizeSubjectKey(t.subject_normalized || t.subject);
			if (norm) topicByKey.set(norm, t.id);
		}

		// Aggregate catalog items by creator
		const byCreator = new Map<
			string,
			{
				creatorName: string;
				handles: Set<string>;
				showrunnerCount: number;
				totalCount: number;
				deepCount: number;
				airings: number;
				words: number;
				languages: Set<string>;
				tools: Set<string>;
				titles: string[];
			}
		>();

		for (const rec of items) {
			const creator = (rec.creatorName || '').trim();
			if (!creator || /^unknown(\s+creator)?$/i.test(creator)) continue;
			const isSr =
				rec.primarySourceType === 'showrunner' || rec.sourceIds.some((s) => s.startsWith('showrunner:'));
			if (options.onlyShowrunnerCloud && !isSr) continue;

			const norm = normalizeSubjectKey(creator) || slugify(creator);
			if (!norm) continue;

			let agg = byCreator.get(norm);
			if (!agg) {
				agg = {
					creatorName: creator,
					handles: new Set(),
					showrunnerCount: 0,
					totalCount: 0,
					deepCount: 0,
					airings: 0,
					words: 0,
					languages: new Set(),
					tools: new Set(),
					titles: []
				};
				byCreator.set(norm, agg);
			}
			agg.totalCount += 1;
			if (isSr) agg.showrunnerCount += 1;
			if (rec.dossierTier !== 'none') agg.deepCount += 1;
			agg.airings += rec.airingCount || 0;
			agg.words += rec.transcriptWordCount || 0;
			if (rec.handle) agg.handles.add(rec.handle);
			if (rec.transcriptLanguage) agg.languages.add(rec.transcriptLanguage);
			for (const tool of detectMentionedAiTools(rec)) agg.tools.add(tool);
			if (agg.titles.length < 5) agg.titles.push(rec.title);
		}

		let unresearchedCount = 0;
		let alreadyQueuedCount = 0;
		let researchedCount = 0;
		const allGaps: SignalCreatorGap[] = [];

		for (const [norm, agg] of byCreator.entries()) {
			if (agg.totalCount < minVideos) continue;
			const docSlug = docByKey.get(norm) ?? null;
			const topicId = topicByKey.get(norm) ?? null;
			const signalStatus: SignalCreatorGap['signalStatus'] = docSlug
				? 'researched'
				: topicId
					? 'topic_queued'
					: 'unresearched';

			if (signalStatus === 'researched') researchedCount += 1;
			else if (signalStatus === 'topic_queued') alreadyQueuedCount += 1;
			else unresearchedCount += 1;

			const priorityScore = Math.round(
				agg.showrunnerCount * 18 +
					agg.deepCount * 6 +
					agg.airings * 10 +
					Math.min(20, agg.words / 250) +
					agg.tools.size * 8 +
					(signalStatus === 'unresearched' ? 25 : 0)
			);

			const rationale = `${agg.showrunnerCount} Showrunner Cloud video(s) (${agg.deepCount} deep-analyzed, ${agg.airings} broadcast airings${agg.tools.size > 0 ? `, tools: ${[...agg.tools].join(', ')}` : ''}) — ${signalStatus === 'unresearched' ? 'no SIGNAL dossier yet' : signalStatus === 'topic_queued' ? 'queued in SIGNAL research topics' : `covered by ${docSlug}`}.`;

			allGaps.push({
				creatorName: agg.creatorName,
				normalizedKey: norm,
				handles: [...agg.handles],
				showrunnerVideoCount: agg.showrunnerCount,
				totalVideoCount: agg.totalCount,
				deepAnalyzedCount: agg.deepCount,
				totalBroadcastAirings: agg.airings,
				totalTranscriptWords: agg.words,
				languages: [...agg.languages],
				detectedTools: [...agg.tools],
				sampleTitles: agg.titles,
				signalStatus,
				signalDocSlug: docSlug,
				signalTopicId: topicId,
				priorityScore,
				rationale
			});
		}

		const statusRank = (s: SignalCreatorGap['signalStatus']) =>
			s === 'unresearched' ? 0 : s === 'topic_queued' ? 1 : 2;
		allGaps.sort(
			(a, b) => statusRank(a.signalStatus) - statusRank(b.signalStatus) || b.priorityScore - a.priorityScore
		);

		// Optional: idempotently enqueue top N unresearched creators into SIGNAL `research_topics`
		const queuedTopicIds: string[] = [];
		if (queueTopN > 0) {
			const now = new Date().toISOString();
			const toQueue = allGaps.filter((g) => g.signalStatus === 'unresearched').slice(0, queueTopN);
			for (const gap of toQueue) {
				const newId = `topic-gap-${slugify(gap.creatorName).slice(0, 32)}-${randomUUID().slice(0, 6)}`;
				await options.signalDb
					.prepare(
						`INSERT INTO research_topics
						 (id, subject, subject_normalized, topic_kind, featured_work, seed_handles_json, seed_urls_json, notes, status, created_at, updated_at)
						 VALUES (?, ?, ?, 'creator', ?, ?, '[]', ?, 'open', ?, ?)`
					)
					.bind(
						newId,
						gap.creatorName,
						gap.normalizedKey,
						gap.sampleTitles[0] ?? '',
						JSON.stringify(gap.handles),
						`Auto-queued from Catalog Intelligence gap scan: ${gap.rationale} Sample works: ${gap.sampleTitles.join(' | ')}`,
						now,
						now
					)
					.run();
				gap.signalStatus = 'topic_queued';
				gap.signalTopicId = newId;
				queuedTopicIds.push(newId);
				unresearchedCount = Math.max(0, unresearchedCount - 1);
				alreadyQueuedCount += 1;
			}
		}

		const visibleGaps = options.onlyUnresearched
			? allGaps.filter((g) => g.signalStatus === 'unresearched')
			: allGaps;

		return {
			ok: true,
			totalCreatorsEvaluated: allGaps.length,
			unresearchedCount,
			alreadyQueuedCount,
			researchedCount,
			queuedNowCount: queuedTopicIds.length,
			queuedTopicIds,
			gaps: visibleGaps.slice(0, limit)
		};
	} finally {
		store.close();
	}
}
