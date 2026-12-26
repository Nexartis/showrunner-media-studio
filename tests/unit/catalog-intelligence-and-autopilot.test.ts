// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	downloadToTempScratch,
	sanitizeWhisperSegments
} from '../../src/lib/server/catalog-intelligence/deep-analyzer';
import {
	buildSonicDspVector,
	bufferToFloat32,
	dotSimilarity,
	float32ToBuffer,
	SONIC_DSP_DIM,
	SONIC_DSP_MODEL_ID
} from '../../src/lib/server/catalog-intelligence/neural-models';
import {
	CatalogIntelligenceStore,
	type DeepCatalogRecord
} from '../../src/lib/server/catalog-intelligence/store';
import type { ContextualCatalogItem } from '../../src/lib/show-compiler/concept-drafter';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeContextualItem(overrides: Partial<ContextualCatalogItem> = {}): ContextualCatalogItem {
	return {
		key: 'did:test:track-1',
		contentDid: 'did:test:track-1',
		mediaDid: null,
		sha256: 'a'.repeat(64),
		localCatalogId: 'local-1',
		title: 'Neon Midnight Drive',
		creatorName: 'Synth Pioneer',
		creatorDid: 'did:test:creator-1',
		creatorEmail: null,
		handle: 'X: @synthpioneer',
		platform: 'X',
		kind: 'clip',
		format: 'music_video',
		genre: 'Synthwave',
		durationSeconds: 185,
		width: 1920,
		height: 1080,
		hasAudio: true,
		availability: 'local_ready',
		localPath: null,
		brandedPath: null,
		reviewDecision: 'approved',
		researchStatus: 'verified',
		safetyStatus: 'clear',
		isPremiere: false,
		primarySourceType: 'showrunner',
		primarySourceName: 'Showrunner Cloud',
		primarySourceBaseUrl: 'https://musicvideoshow.ai',
		sourceIds: ['showrunner'],
		sourceNames: ['Showrunner Cloud'],
		downloadPolicy: null,
		remoteStatus: null,
		uploadedAt: null,
		thumbnailUrl: null,
		description: 'Cyberpunk rain-soaked synthwave drive through Tokyo.',
		airingCount: 0,
		playlistAppearances: 0,
		lastAiredAt: null,
		daysSinceLastAired: null,
		neverAired: true,
		isFavorite: false,
		priorEpisodes: [],
		signalDossierSlug: null,
		signalSummary: null,
		bpm: 124,
		integratedLufs: -13.2,
		energy: 0.82,
		energyBand: 'high',
		openingCadence: null,
		endingCadence: null,
		recommendedExitTemplate: null,
		narrativeWeight: 0.5,
		moods: ['electric', 'nocturnal'],
		themes: ['cyberpunk', 'night'],
		seasons: [],
		tags: ['synthwave', 'neon'],
		searchText: 'neon midnight drive synth pioneer synthwave cyberpunk',
		...overrides
	};
}

describe('sanitizeWhisperSegments (Whisper anti-hallucination scrubber)', () => {
	it('strips music stage directions and bracket tags while preserving real lyrics', () => {
		const res = sanitizeWhisperSegments([
			{ startSec: 0, endSec: 5, text: '(upbeat electronic music)' },
			{ startSec: 5, endSec: 10, text: '[BLANK_AUDIO]' },
			{ startSec: 10, endSec: 14, text: '♪ ♫' },
			{ startSec: 14, endSec: 20, text: 'We ride through the neon rain [synth solo]' },
			{ startSec: 20, endSec: 26, text: '(dramatic guitar) Shadows fall on chrome' }
		]);
		expect(res.segments).toHaveLength(2);
		expect(res.segments[0].text).toBe('We ride through the neon rain');
		expect(res.segments[1].text).toBe('Shadows fall on chrome');
		expect(res.text).toBe('We ride through the neon rain Shadows fall on chrome');
		expect(res.wordCount).toBe(10);
	});

	it('collapses consecutive identical hallucination segments and intra-segment repeat loops', () => {
		const res = sanitizeWhisperSegments([
			{ startSec: 0, endSec: 2, text: 'hold on hold on hold on hold on hold on hold on' },
			{ startSec: 2, endSec: 4, text: 'Thank you.' },
			{ startSec: 4, endSec: 6, text: 'Thank you.' },
			{ startSec: 6, endSec: 8, text: 'Thank you.' },
			{ startSec: 8, endSec: 10, text: 'Thank you.' },
			{ startSec: 10, endSec: 14, text: 'Neon skyline burning bright' }
		]);
		// Intra-segment 6x loop collapsed to 2x; 4x identical consecutive segments capped at 2
		expect(res.segments[0].text).toBe('hold on, hold on');
		expect(res.segments.filter((s) => s.text === 'Thank you.')).toHaveLength(2);
		expect(res.segments.at(-1)?.text).toBe('Neon skyline burning bright');
	});
});

describe('buildSonicDspVector (16-dim normalized sonic/visual pacing vector)', () => {
	function makeRecord(overrides: Partial<DeepCatalogRecord> = {}): DeepCatalogRecord {
		const dir = makeTempDir('sonic-vec-');
		const store = new CatalogIntelligenceStore(join(dir, 'catalog.db'));
		store.upsertFromContextualItems([makeContextualItem()]);
		const base = store.getByIdOrKey('did:test:track-1')!;
		store.close();
		return { ...base, ...overrides };
	}

	it('produces a 16-dim L2-normalized Float32Array and separates contrasting aesthetics', () => {
		const neonKinetic = makeRecord({
			bpm: 138,
			energy: 0.9,
			energyBand: 'high',
			averageLuminance: 0.78,
			averageSaturation: 0.85,
			cutsPerMinute: 36,
			averageMotionDelta: 34,
			visualTone: 'vivid_bright',
			colorSaturation: 'neon_vivid',
			dominantPalette: 'neon_magenta',
			visualPacing: 'frenetic',
			speechVsMusicHint: 'music_dominant'
		});
		const darkSpoken = makeRecord({
			bpm: 72,
			energy: 0.2,
			energyBand: 'chill',
			averageLuminance: 0.14,
			averageSaturation: 0.12,
			cutsPerMinute: 4,
			averageMotionDelta: 4,
			visualTone: 'noir_dark',
			colorSaturation: 'muted',
			dominantPalette: 'noir_slate',
			visualPacing: 'slow',
			speechVsMusicHint: 'spoken_narrative'
		});

		const vNeon = buildSonicDspVector(neonKinetic);
		const vDark = buildSonicDspVector(darkSpoken);
		expect(vNeon).toHaveLength(SONIC_DSP_DIM);
		expect(vDark).toHaveLength(SONIC_DSP_DIM);
		expect(dotSimilarity(vNeon, vNeon)).toBeCloseTo(1.0, 5);
		expect(dotSimilarity(vDark, vDark)).toBeCloseTo(1.0, 5);
		expect(dotSimilarity(vNeon, vDark)).toBeLessThan(0.75);
		// Luminance/saturation in [0..1] must NOT be collapsed by /255
		expect(vNeon[5]).toBeGreaterThan(vDark[5] * 2);
		expect(vNeon[6]).toBeGreaterThan(vDark[6] * 2);
	});

	it('caps lyric density divisor at 480s so 1-hour episodes remain comparable to 8-min clips', () => {
		const clip8m = makeRecord({ durationSeconds: 480, transcriptWordCount: 400 });
		const ep60m = makeRecord({ durationSeconds: 3600, transcriptWordCount: 400 });
		const v8 = buildSonicDspVector(clip8m);
		const v60 = buildSonicDspVector(ep60m);
		expect(dotSimilarity(v8, v60)).toBeCloseTo(1.0, 6);
	});
});

describe('CatalogIntelligenceStore (multimodal embeddings, FTS5 & similarity graph)', () => {
	it('round-trips Float32 embeddings, FTS5 rankings, and typed similarity neighbors', () => {
		const dir = makeTempDir('catalog-store-');
		const store = new CatalogIntelligenceStore(join(dir, 'catalog-intelligence.db'));
		try {
			store.upsertFromContextualItems([
				makeContextualItem({
					key: 'did:test:a',
					contentDid: 'did:test:a',
					title: 'Cyberpunk Skyline',
					creatorName: 'Luna AI',
					description: 'Neon rain over futuristic megacity'
				}),
				makeContextualItem({
					key: 'did:test:b',
					contentDid: 'did:test:b',
					sha256: 'b'.repeat(64),
					localCatalogId: 'local-2',
					title: 'Winter Cabin Fireplace',
					creatorName: 'Hearth Folk',
					genre: 'Acoustic Holiday',
					description: 'Cozy acoustic holiday snow cabin'
				})
			]);

			// FTS5 ranked search
			const ftsHits = store.searchFtsRanked('cyberpunk neon', 10);
			expect(ftsHits.length).toBeGreaterThanOrEqual(1);
			expect(ftsHits[0].itemKey).toBe('did:test:a');

			// Embedding Float32 binary round-trip
			const recA = store.getByIdOrKey('did:test:a')!;
			const vecA = buildSonicDspVector(recA);
			store.upsertEmbedding({
				itemKey: 'did:test:a',
				modality: 'sonic_dsp',
				modelId: SONIC_DSP_MODEL_ID,
				dim: SONIC_DSP_DIM,
				vectorBlob: float32ToBuffer(vecA),
				contentHash: 'hash-a'
			});

			const loaded = store.listEmbeddings('sonic_dsp');
			expect(loaded).toHaveLength(1);
			expect(loaded[0].modelId).toBe(SONIC_DSP_MODEL_ID);
			const restored = bufferToFloat32(loaded[0].vectorBlob);
			expect(dotSimilarity(vecA, restored)).toBeCloseTo(1.0, 6);

			// Similarity edges + neighbor lookup
			store.replaceAllSimilarityEdges([
				{
					sourceKey: 'did:test:a',
					targetKey: 'did:test:b',
					edgeType: 'visual',
					score: 0.74,
					reason: 'CLIP visual twin'
				}
			]);

			const stats = store.getEmbeddingStats();
			expect(stats.sonicDspCount).toBe(1);
			expect(stats.similarityEdgeCount).toBe(1);
			expect(stats.modelsByModality.sonic_dsp).toBe(SONIC_DSP_MODEL_ID);

			const neighbors = store.getSimilarityNeighbors('did:test:a', { edgeType: 'visual', limit: 5 });
			expect(neighbors).toHaveLength(1);
			expect(neighbors[0].target.title).toBe('Winter Cabin Fireplace');
			expect(neighbors[0].score).toBeCloseTo(0.74, 5);
		} finally {
			store.close();
		}
	});
});

describe('downloadToTempScratch (HTTP Range resume for multi-GB cloud streams)', () => {
	it('resumes losslessly via HTTP 206 Range after a mid-stream CDN termination and preserves exact SHA-256', async () => {
		const dir = makeTempDir('range-resume-');
		const fullPayload = Buffer.from('A'.repeat(4096) + 'B'.repeat(4096) + 'C'.repeat(2048));
		const expectedSha = createHash('sha256').update(fullPayload).digest('hex');
		const rangeHeaders: Array<string | null> = [];
		let callCount = 0;

		const mockFetch: typeof fetch = async (_url, init) => {
			callCount += 1;
			const hdrs = new Headers(init?.headers);
			rangeHeaders.push(hdrs.get('Range'));

			if (callCount === 1) {
				// First request: deliver first 4096 bytes to disk, then terminate mid-stream (simulating Cloudflare 15m cutoff)
				let sent = false;
				const body = new ReadableStream<Uint8Array>({
					async pull(controller) {
						if (!sent) {
							sent = true;
							controller.enqueue(fullPayload.subarray(0, 4096));
							return;
						}
						// Inject the disconnect only after the first chunk reaches the scratch file.
						await vi.waitFor(
							() => {
								const files = readdirSync(dir);
								expect(files).toHaveLength(1);
								expect(
									readFileSync(join(dir, files[0])).equals(fullPayload.subarray(0, 4096))
								).toBe(true);
							},
							{ interval: 10, timeout: 3000 }
						);
						controller.error(
							new Error('terminated | Response body length does not match content-length header')
						);
					}
				});
				return new Response(body, {
					status: 200,
					headers: { 'content-length': String(fullPayload.length) }
				});
			}

			// Second request: must ask for Range: bytes=4096- and return 206 Partial Content
			const remaining = fullPayload.subarray(4096);
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(remaining);
					controller.close();
				}
			});
			return new Response(body, {
				status: 206,
				headers: {
					'content-length': String(remaining.length),
					'content-range': `bytes 4096-${fullPayload.length - 1}/${fullPayload.length}`
				}
			});
		};

		const res = await downloadToTempScratch({
			url: 'https://musicvideoshow.ai/api/media/test.mp4',
			auth: false,
			authHeaders: {},
			session: null,
			scratchDir: dir,
			fetchImpl: mockFetch,
			retryDelayMs: 0
		});

		expect(callCount).toBe(2);
		expect(rangeHeaders).toEqual([null, 'bytes=4096-']);
		expect(res.bytes).toBe(fullPayload.length);
		expect(res.sha256).toBe(expectedSha);
		expect(readFileSync(res.filePath).equals(fullPayload)).toBe(true);
	});
});
