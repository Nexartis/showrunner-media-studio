// SPDX-License-Identifier: MIT
/**
 * U2 catalog-enrichment contract.
 *
 * The DJ Sets editor catalog must expose every merged field, and none of it may
 * be fabricated: a field either traces to a real source tier or stays absent.
 * The property assertions run everywhere; the artifact assertions activate once
 * the generated `catalog-v2.json` carries metadata.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
	CATALOG_METADATA_FIELDS,
	enrichCatalogItem,
	type CatalogBaseItem,
	type CatalogMetadata
} from '../../src/lib/curation/metadata.ts';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CATALOG_PATH =
	process.env.DJ_SETS_CATALOG_PATH ??
	join(REPO_ROOT, '.media-studio', 'artifacts', 'dj-sets-drafts-v2', 'catalog-v2.json');
const ANALYSIS_DIR = join(REPO_ROOT, '.media-studio', 'artifacts', 'analysis');

const SHA = 'a'.repeat(64);
const INVENTORY_SHA = 'c'.repeat(64);

const PLACEHOLDERS = /^(unknown|n\/a|tbd|none|untitled|null)$/iu;

function baseItem(overrides: Partial<CatalogBaseItem> = {}): CatalogBaseItem {
	return {
		id: '/media/PamelaArsena_Echoes.mp4',
		path: '/media/PamelaArsena_Echoes.mp4',
		name: 'PamelaArsena_Echoes.mp4',
		kind: 'clip',
		durationSeconds: 180,
		...overrides
	};
}

function valuesOf(metadata: CatalogMetadata): unknown[] {
	return Object.values(metadata);
}

describe('catalog metadata merge — all fields, no fabrication (U2)', () => {
	it('populates every catalog metadata field from its real source tier', () => {
		const item = enrichCatalogItem(baseItem(), {
			analysis: {
				sha256: SHA,
				technical: {
					width: 1920,
					height: 1080,
					fps: 30,
					audioChannels: 2,
					audioCodec: 'aac',
					loudnessLufs: -14.2
				},
				safety: { status: 'clear', reasons: ['local_max_nsfw_score:0.0028'] }
			},
			inventory: {
				sha256: INVENTORY_SHA,
				size: 25_000_000,
				mtimeMs: 1_700_000_000_000,
				probe: {
					width: 3840,
					height: 2160,
					fps: 24,
					hasAudio: false,
					artist: 'Cache Artist',
					label: 'LunaVega',
					genre: 'Electronic',
					tags: ['branded', 'winter'],
					branding: 'LunaVega Winter 2026',
					safety: 'blocked'
				}
			},
			showrunner: {
				contentDid: 'did:webvh:dev.ocmeregistry.com:content:0001',
				creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:0002',
				creatorName: 'Pamela Arsena',
				title: 'Echoes of Eternal Light',
				uploadedAt: '2026-11-21T16:32:23.000Z'
			}
		});

		for (const field of CATALOG_METADATA_FIELDS) {
			expect(item[field], `missing ${field}`).toBeDefined();
		}

		expect(item.sha256).toBe(SHA);
		expect(item.width).toBe(1920);
		expect(item.height).toBe(1080);
		expect(item.fps).toBe(30);
		expect(item.hasAudio).toBe(true);
		expect(item.loudnessLufs).toBe(-14.2);
		expect(item.safety).toBe('clear');
		expect(item.reasons).toEqual(['local_max_nsfw_score:0.0028']);
		expect(item.artist).toBe('Cache Artist');
		expect(item.label).toBe('LunaVega');
		expect(item.genre).toBe('Electronic');
		expect(item.tags).toEqual(['branded', 'winter']);
		expect(item.branding).toBe('LunaVega Winter 2026');
		expect(item.contentDid).toBe('did:webvh:dev.ocmeregistry.com:content:0001');
		expect(item.creatorDid).toBe('did:webvh:dev.ocmeregistry.com:creator:0002');
		expect(item.creatorName).toBe('Pamela Arsena');
		expect(item.title).toBe('Echoes of Eternal Light');
		expect(item.uploadedAt).toBe('2026-11-21T16:32:23.000Z');
		expect(item.sizeBytes).toBe(25_000_000);
		expect(item.mtimeMs).toBe(1_700_000_000_000);
	});

	it('never invents a placeholder for a field without evidence', () => {
		const sparse = enrichCatalogItem(baseItem(), {});
		expect(sparse.artist).toBe('PamelaArsena');
		expect(
			valuesOf(sparse).some((value) => typeof value === 'string' && PLACEHOLDERS.test(value))
		).toBe(false);
		for (const field of [
			'sha256',
			'width',
			'height',
			'fps',
			'hasAudio',
			'safety',
			'label'
		] as const) {
			expect(sparse[field], `should stay absent: ${field}`).toBeUndefined();
		}
	});

	it('reconstructs no metadata for an unstructured name or a bumper', () => {
		const unstructured = enrichCatalogItem(
			baseItem({ id: '/m/video.mp4', path: '/m/video.mp4', name: 'video.mp4' })
		);
		expect(unstructured).toEqual({
			id: '/m/video.mp4',
			path: '/m/video.mp4',
			name: 'video.mp4',
			kind: 'clip',
			durationSeconds: 180
		});

		const bumper = enrichCatalogItem(baseItem({ name: 'CMM_Bumper.mp4', kind: 'bumper' }));
		expect(bumper.artist).toBeUndefined();
	});

	it('never claims audio presence without audio evidence', () => {
		const silentEvidence = enrichCatalogItem(baseItem(), {
			analysis: { technical: { audioChannels: 0 } }
		});
		expect(silentEvidence.hasAudio).toBe(false);

		const noEvidence = enrichCatalogItem(baseItem(), {
			analysis: { technical: { width: 1280, height: 720, fps: 25 } }
		});
		expect(noEvidence.hasAudio).toBeUndefined();
	});

	it('carries only well-formed DIDs when identity metadata is sourced', () => {
		const item = enrichCatalogItem(baseItem(), {
			showrunner: {
				contentDid: 'did:webvh:dev.ocmeregistry.com:content:0001',
				creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:0002'
			}
		});
		expect(item.contentDid).toMatch(/^did:/u);
		expect(item.creatorDid).toMatch(/^did:/u);
	});

	it('rejects malformed digest/identity values instead of copying them through', () => {
		const item = enrichCatalogItem(baseItem(), {
			analysis: { sha256: 'not-a-digest', technical: { width: 1920 } },
			showrunner: { contentDid: 42 as unknown as string, creatorDid: '' }
		});
		expect(item.sha256).toBeUndefined();
		expect(item.contentDid).toBeUndefined();
		expect(item.creatorDid).toBeUndefined();
	});
});

type Json = Record<string, unknown>;

interface CatalogItem {
	name?: string;
	id?: string;
	path?: string;
	kind?: string;
	durationSeconds?: number;
	[key: string]: unknown;
}

interface AnalysisRecord {
	sha256?: string;
	path?: string;
	technical?: {
		durationSeconds?: number;
		width?: number;
		height?: number;
		fps?: number;
		audioCodec?: string;
		audioChannels?: number;
	};
	safety?: { status?: string };
}

function readJson(file: string): Json | null {
	try {
		return JSON.parse(readFileSync(file, 'utf8')) as Json;
	} catch {
		return null;
	}
}

function loadAnalysis(): AnalysisRecord[] {
	if (!existsSync(ANALYSIS_DIR)) return [];
	return readdirSync(ANALYSIS_DIR)
		.filter((name) => name.endsWith('.json'))
		.map((name) => readJson(join(ANALYSIS_DIR, name)) as AnalysisRecord | null)
		.filter((record): record is AnalysisRecord => Boolean(record?.sha256));
}

function loadCatalog(): CatalogItem[] {
	if (!existsSync(CATALOG_PATH)) return [];
	const parsed = readJson(CATALOG_PATH);
	return Array.isArray(parsed?.items) ? (parsed?.items as CatalogItem[]) : [];
}

const ANALYSIS = loadAnalysis();
const ANALYSIS_BY_PATH = new Map(ANALYSIS.map((record) => [record.path, record]));
const CATALOG = loadCatalog();
const ENRICHED =
	ANALYSIS.length > 0 &&
	CATALOG.some(
		(item) => typeof item.sha256 === 'string' && Boolean(item.path && ANALYSIS_BY_PATH.has(item.path))
	);

describe.skipIf(!ENRICHED)('catalog-v2.json artifact — measured values only', () => {
	it('exposes the measured technical and safety fields for every analyzed clip', () => {
		const analyzedClips = CATALOG.filter(
			(item) => item.kind === 'clip' && item.path && ANALYSIS_BY_PATH.has(item.path)
		);
		expect(analyzedClips.length).toBeGreaterThan(0);
		const missing: string[] = [];
		for (const item of analyzedClips) {
			for (const field of ['sha256', 'width', 'height', 'fps', 'hasAudio', 'safety'] as const) {
				if (item[field] === undefined) missing.push(`${item.name ?? item.id}: ${field}`);
			}
		}
		expect(missing).toEqual([]);
	});

	it('never publishes a digest, dimension, duration or safety the analysis contradicts', () => {
		const findings: string[] = [];
		for (const item of CATALOG) {
			const record = item.path ? ANALYSIS_BY_PATH.get(item.path) : undefined;
			if (!record) continue;
			const label = item.name ?? item.id ?? '<unknown>';
			if (typeof item.sha256 === 'string' && item.sha256 !== record.sha256) {
				findings.push(`${label}: sha256 ${item.sha256} != analysis ${record.sha256}`);
			}
			for (const field of ['width', 'height', 'fps'] as const) {
				const measured = record.technical?.[field];
				if (
					typeof item[field] === 'number' &&
					typeof measured === 'number' &&
					item[field] !== measured
				) {
					findings.push(`${label}: ${field} ${item[field]} != measured ${measured}`);
				}
			}
			if (
				typeof item.durationSeconds === 'number' &&
				typeof record.technical?.durationSeconds === 'number' &&
				Math.abs(item.durationSeconds - record.technical.durationSeconds) > 0.5
			) {
				findings.push(
					`${label}: duration ${item.durationSeconds} != measured ${record.technical.durationSeconds}`
				);
			}
			if (
				typeof item.safety === 'string' &&
				record.safety?.status &&
				item.safety !== record.safety.status
			) {
				findings.push(`${label}: safety ${item.safety} != analysis ${record.safety.status}`);
			}
		}
		expect(findings).toEqual([]);
	});

	it('keeps probe-only metadata well-formed and never invents a safety verdict', () => {
		// Bumpers have no analysis record; their technical fields come from the
		// inventory probe tier. That is legitimate evidence, but a safety verdict
		// and a 64-hex digest are the only shapes allowed there.
		const findings: string[] = [];
		for (const item of CATALOG) {
			if (item.path && ANALYSIS_BY_PATH.has(item.path)) continue;
			const label = item.name ?? item.id ?? '<unknown>';
			for (const field of ['width', 'height'] as const) {
				if (
					item[field] !== undefined &&
					(!Number.isInteger(item[field]) || Number(item[field]) <= 0)
				) {
					findings.push(`${label}: ${field} ${String(item[field])} is not a positive integer`);
				}
			}
			if (item.fps !== undefined && (typeof item.fps !== 'number' || !(item.fps > 0))) {
				findings.push(`${label}: fps ${String(item.fps)} is not positive`);
			}
			if (item.hasAudio !== undefined && typeof item.hasAudio !== 'boolean') {
				findings.push(`${label}: hasAudio ${String(item.hasAudio)} is not boolean`);
			}
			if (item.safety !== undefined) {
				findings.push(`${label}: safety ${String(item.safety)} with no analysis record`);
			}
			if (item.sha256 !== undefined && !/^[a-f0-9]{64}$/u.test(String(item.sha256))) {
				findings.push(`${label}: sha256 ${String(item.sha256)} is not a digest`);
			}
		}
		expect(findings).toEqual([]);
	});

	it('publishes only well-formed DIDs and no placeholder text', () => {
		const findings: string[] = [];
		for (const item of CATALOG) {
			const label = item.name ?? item.id ?? '<unknown>';
			for (const field of ['contentDid', 'creatorDid'] as const) {
				const value = item[field];
				if (value !== undefined && (typeof value !== 'string' || !value.startsWith('did:'))) {
					findings.push(`${label}: ${field} ${String(value)}`);
				}
			}
			for (const [field, value] of Object.entries(item)) {
				if (typeof value === 'string' && PLACEHOLDERS.test(value)) {
					findings.push(`${label}: ${field}=${value}`);
				}
			}
		}
		expect(findings).toEqual([]);
	});
});
