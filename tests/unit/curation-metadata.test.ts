// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	countCatalogMetadataFields,
	enrichCatalogItem,
	filterCatalogItems,
	hasCatalogMetadataValue,
	indexShowrunnerMetadata,
	lookupShowrunnerMetadata,
	mergeCatalogMetadata,
	metadataFromFilename,
	normalizeShowrunnerRecord,
	parseShowrunnerMetadataDocument,
	type CatalogBaseItem,
	type EnrichedCatalogItem
} from '../../src/lib/curation/metadata.ts';

const SHA_LOWER = 'a'.repeat(64);
const SHA_UPPER = 'A'.repeat(64);
const SHA_CACHE = 'b'.repeat(64);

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

describe('catalog metadata merge precedence', () => {
	it('prefers analysis over inventory for every overlapping technical field', () => {
		const merged = mergeCatalogMetadata({
			analysis: {
				sha256: SHA_UPPER,
				technical: {
					width: 3840,
					height: 2160,
					fps: 29.97,
					audioCodec: 'aac',
					loudnessLufs: -14.2
				},
				safety: { status: 'clear', reasons: ['local_max_nsfw_score:0.0028'] }
			},
			inventory: {
				sha256: SHA_CACHE,
				size: 1234,
				mtimeMs: 1_700_000_000_000,
				probe: {
					width: 1920,
					height: 1080,
					fps: 30,
					artist: 'Cache Artist',
					safety: 'blocked'
				}
			}
		});

		expect(merged.sha256).toBe(SHA_LOWER);
		expect(merged.width).toBe(3840);
		expect(merged.height).toBe(2160);
		expect(merged.fps).toBe(29.97);
		expect(merged.hasAudio).toBe(true);
		expect(merged.loudnessLufs).toBe(-14.2);
		expect(merged.safety).toBe('clear');
		expect(merged.reasons).toEqual(['local_max_nsfw_score:0.0028']);
		expect(merged.artist).toBe('Cache Artist');
		expect(merged.sizeBytes).toBe(1234);
		expect(merged.mtimeMs).toBe(1_700_000_000_000);
	});

	it('prefers inventory over showrunner and showrunner over filename', () => {
		const merged = mergeCatalogMetadata({
			inventory: {
				probe: {
					artist: 'Inventory Artist',
					label: 'Inventory Label',
					branding: 'Inventory Brand',
					tags: ['inventory-tag']
				}
			},
			showrunner: {
				artist: 'Showrunner Artist',
				label: 'Showrunner Label',
				genre: 'Techno',
				tags: ['showrunner-tag'],
				branding: 'Showrunner Brand',
				contentDid: 'did:ocme:content:1',
				creatorDid: 'did:ocme:creator:1',
				creatorName: 'Creator One'
			},
			filename: { fileName: 'FilenameArtist_Title.mp4', kind: 'clip' }
		});

		expect(merged.artist).toBe('Inventory Artist');
		expect(merged.label).toBe('Inventory Label');
		expect(merged.branding).toBe('Inventory Brand');
		expect(merged.tags).toEqual(['inventory-tag']);
		expect(merged.genre).toBe('Techno');
		expect(merged.contentDid).toBe('did:ocme:content:1');
		expect(merged.creatorDid).toBe('did:ocme:creator:1');
		expect(merged.creatorName).toBe('Creator One');
	});

	it('lets showrunner fill fields inventory lacks, and filename only fills the rest', () => {
		const merged = mergeCatalogMetadata({
			inventory: { probe: { tags: ['tag'] } },
			showrunner: { genre: 'House' },
			filename: { fileName: 'FilenameArtist_Title.mp4', kind: 'clip' }
		});

		expect(merged.tags).toEqual(['tag']);
		expect(merged.genre).toBe('House');
		expect(merged.artist).toBe('FilenameArtist');
	});

	it('copies tag arrays instead of sharing mutable source state', () => {
		const tags = ['one'];
		const merged = mergeCatalogMetadata({ inventory: { probe: { tags } } });
		expect(merged.tags).toEqual(['one']);
		merged.tags?.push('two');
		expect(tags).toEqual(['one']);
	});
});

describe('no fabrication', () => {
	it('returns an empty metadata plane when no source has evidence', () => {
		expect(mergeCatalogMetadata({})).toEqual({});
	});

	it('keeps invalid or blank values undefined instead of defaulting them', () => {
		const merged = mergeCatalogMetadata({
			analysis: {
				sha256: 'not-a-digest',
				technical: { width: -1, height: 1.5, fps: 0, audioCodec: '', audioChannels: 0 },
				safety: { status: 'totally_clear', reasons: [] }
			},
			inventory: {
				sha256: '',
				size: -5,
				mtimeMs: 'yesterday',
				probe: { artist: '   ', label: '', genre: ' ', tags: [], branding: '' }
			}
		});

		expect(merged).toEqual({ hasAudio: false });
	});

	it('does not derive an artist from bumpers or unstructured filenames', () => {
		expect(metadataFromFilename('CMM_ArtistWanted_Bumper.mp4', 'bumper')).toEqual({});
		expect(metadataFromFilename('test.mp4', 'clip')).toEqual({});
		expect(metadataFromFilename('123_Title.mp4', 'clip')).toEqual({});
		expect(metadataFromFilename('bumper_Title.mp4', 'clip')).toEqual({});
	});

	it('enriches an item without inventing defaults such as artist "Unknown"', () => {
		const enriched = enrichCatalogItem(baseItem());
		expect(enriched).toEqual({
			id: '/media/PamelaArsena_Echoes.mp4',
			path: '/media/PamelaArsena_Echoes.mp4',
			name: 'PamelaArsena_Echoes.mp4',
			kind: 'clip',
			durationSeconds: 180,
			artist: 'PamelaArsena'
		});
		expect(enriched.sha256).toBeUndefined();
		expect(enriched.safety).toBeUndefined();
		expect(enriched.label).toBeUndefined();
	});
});

describe('filename reconstruction', () => {
	it('derives the artist prefix of a branded clip', () => {
		expect(metadataFromFilename('S.Oliver_Drain_It_Out.mp4', 'clip')).toEqual({
			artist: 'S.Oliver'
		});
		expect(metadataFromFilename('PZF_Align_(2026 Remix).mp4', 'clip')).toEqual({
			artist: 'PZF'
		});
		expect(metadataFromFilename('Chrystenerae+Suite_Dreams_Episode1Everelle.mp4', 'clip')).toEqual({
			artist: 'Chrystenerae+Suite'
		});
	});

	it('derives nothing when the kind is not explicitly a clip', () => {
		expect(metadataFromFilename('Artist_Title.mp4')).toEqual({});
		expect(metadataFromFilename('Artist_Title.mp4', 'generated')).toEqual({});
	});
});

describe('audio presence', () => {
	it('is true when analysis reports an audio codec', () => {
		const merged = mergeCatalogMetadata({
			analysis: { technical: { audioCodec: 'aac' } }
		});
		expect(merged.hasAudio).toBe(true);
	});

	it('is false only on positive evidence (codec "none" or zero channels)', () => {
		expect(mergeCatalogMetadata({ analysis: { technical: { audioCodec: 'none' } } }).hasAudio).toBe(
			false
		);
		expect(mergeCatalogMetadata({ analysis: { technical: { audioChannels: 0 } } }).hasAudio).toBe(
			false
		);
	});

	it('stays undefined when no source carries audio evidence', () => {
		expect(mergeCatalogMetadata({ inventory: { probe: { width: 1920 } } }).hasAudio).toBe(
			undefined
		);
	});
});

describe('normalisation', () => {
	it('trims, dedupes case-insensitively and splits comma string tags', () => {
		const merged = mergeCatalogMetadata({
			inventory: { probe: { tags: [' Techno ', 'techno', 'Live', '', 'live'] } }
		});
		expect(merged.tags).toEqual(['Techno', 'Live']);

		const fromString = mergeCatalogMetadata({
			inventory: { probe: { tags: 'Techno, House ,techno' } }
		});
		expect(fromString.tags).toEqual(['Techno', 'House']);
	});

	it('normalises a single analysis reason string into a list', () => {
		const merged = mergeCatalogMetadata({
			analysis: { safety: { status: 'needs_review', reasons: 'gore_not_modelled_locally' } }
		});
		expect(merged.reasons).toEqual(['gore_not_modelled_locally']);
	});

	it('accepts only the four safety states', () => {
		expect(mergeCatalogMetadata({ inventory: { probe: { safety: 'unknown' } } }).safety).toBe(
			'unknown'
		);
		expect(
			mergeCatalogMetadata({ inventory: { probe: { safety: 'green' } } }).safety
		).toBeUndefined();
	});
});

describe('Showrunner/DID documents', () => {
	it('parses a bare record, an array and a container document', () => {
		const bare = parseShowrunnerMetadataDocument({ artist: 'Solo' });
		expect(bare).toHaveLength(1);
		expect(bare[0]?.artist).toBe('Solo');

		const array = parseShowrunnerMetadataDocument([{ genre: 'House' }, { genre: 'Techno' }]);
		expect(array.map((record) => record.genre)).toEqual(['House', 'Techno']);

		const container = parseShowrunnerMetadataDocument({
			items: [{ creatorName: 'Creator A' }, { creatorName: 'Creator B' }]
		});
		expect(container.map((record) => record.creatorName)).toEqual(['Creator A', 'Creator B']);
	});

	it('maps DID document id/controller to content/creator DIDs', () => {
		const records = parseShowrunnerMetadataDocument({
			id: 'did:ocme:content:abc',
			controller: 'did:ocme:creator:xyz'
		});
		expect(records).toHaveLength(1);
		expect(records[0]?.contentDid).toBe('did:ocme:content:abc');
		expect(records[0]?.creatorDid).toBe('did:ocme:creator:xyz');
	});

	it('ignores documents with no recognised metadata', () => {
		expect(parseShowrunnerMetadataDocument({ foo: 'bar' })).toEqual([]);
		expect(parseShowrunnerMetadataDocument({ schemaVersion: 1, entries: {} })).toEqual([]);
		expect(normalizeShowrunnerRecord({ unrelated: true })).toBeUndefined();
	});

	it('normalises download-queue records with path, digest and creator fields', () => {
		const records = parseShowrunnerMetadataDocument({
			downloads: [
				{
					localPath: '/media/PamelaArsena_Echoes.mp4',
					sha256: SHA_UPPER,
					kind: 'branded',
					creatorName: 'Pamela Arsena',
					creatorDid: 'did:ocme:creator:pamela',
					contentDid: 'did:ocme:content:echoes',
					genre: 'Synthwave',
					branding: 'LunaVega',
					tags: 'synthwave, night'
				}
			]
		});
		expect(records).toHaveLength(1);
		const record = records[0]!;
		expect(record.fileName).toBe('PamelaArsena_Echoes.mp4');
		expect(record.sha256).toBe(SHA_LOWER);
		expect(record.creatorName).toBe('Pamela Arsena');
		expect(record.branding).toBe('LunaVega');
		expect(record.tags).toEqual(['synthwave', 'night']);
	});

	it('indexes records by path, filename, digest and content DID', () => {
		const records = parseShowrunnerMetadataDocument({
			downloads: [
				{
					localPath: '/media/PamelaArsena_Echoes.mp4',
					sha256: SHA_LOWER,
					contentDid: 'did:ocme:content:echoes',
					creatorName: 'Pamela Arsena'
				}
			]
		});
		const index = indexShowrunnerMetadata(records);

		expect(lookupShowrunnerMetadata(index, { path: '/media/PamelaArsena_Echoes.mp4' })).toBe(
			records[0]
		);
		expect(lookupShowrunnerMetadata(index, { name: 'PamelaArsena_Echoes.mp4' })).toBe(records[0]);
		expect(lookupShowrunnerMetadata(index, { sha256: SHA_UPPER })).toBe(records[0]);
		expect(lookupShowrunnerMetadata(index, { path: '/media/Absent.mp4' })).toBeUndefined();
		expect(index.byContentDid.get('did:ocme:content:echoes')).toBe(records[0]);
	});
});

describe('catalog enrichment', () => {
	it('keeps every base field and adds merged metadata', () => {
		const enriched = enrichCatalogItem(baseItem(), {
			analysis: {
				technical: { width: 1920, height: 1080, fps: 30, audioCodec: 'aac' },
				safety: { status: 'clear', reasons: ['model_ok'] }
			},
			showrunner: {
				artist: 'Pamela Arsena',
				genre: 'Synthwave',
				contentDid: 'did:ocme:content:echoes',
				creatorDid: 'did:ocme:creator:pamela',
				creatorName: 'Pamela Arsena'
			}
		});

		expect(enriched.id).toBe('/media/PamelaArsena_Echoes.mp4');
		expect(enriched.name).toBe('PamelaArsena_Echoes.mp4');
		expect(enriched.kind).toBe('clip');
		expect(enriched.durationSeconds).toBe(180);
		expect(enriched.artist).toBe('Pamela Arsena');
		expect(enriched.width).toBe(1920);
		expect(enriched.hasAudio).toBe(true);
		expect(enriched.safety).toBe('clear');
		expect(enriched.contentDid).toBe('did:ocme:content:echoes');
	});
});

describe('catalog filtering', () => {
	const items: EnrichedCatalogItem[] = [
		enrichCatalogItem(baseItem({ id: 'a', name: 'PamelaArsena_Echoes.mp4' }), {
			showrunner: {
				artist: 'Pamela Arsena',
				label: 'Night Drive',
				genre: 'Synthwave',
				tags: ['night', 'synth'],
				branding: 'LunaVega',
				contentDid: 'did:ocme:content:echoes',
				creatorDid: 'did:ocme:creator:pamela',
				creatorName: 'Pamela Arsena'
			},
			analysis: {
				technical: { audioCodec: 'aac' },
				safety: { status: 'clear', reasons: ['gore_not_modelled_locally'] }
			}
		}),
		enrichCatalogItem(
			baseItem({
				id: '/media/CMM_Bumper.mp4',
				path: '/media/CMM_Bumper.mp4',
				name: 'CMM_Bumper.mp4',
				kind: 'bumper'
			}),
			{
				analysis: {
					technical: { audioCodec: 'none' },
					safety: { status: 'blocked', reasons: ['nsfw_score_high'] }
				}
			}
		)
	];

	it('searches every metadata field case-insensitively', () => {
		expect(filterCatalogItems(items, { q: 'pamela' })).toHaveLength(1);
		expect(filterCatalogItems(items, { q: 'synthwave' })).toHaveLength(1);
		expect(filterCatalogItems(items, { q: 'night drive' })).toHaveLength(1);
		expect(filterCatalogItems(items, { q: 'did:ocme:creator:pamela' })).toHaveLength(1);
		expect(filterCatalogItems(items, { q: 'gore_not_modelled' })).toHaveLength(1);
		expect(filterCatalogItems(items, { q: 'lunavega' })).toHaveLength(1);
		expect(filterCatalogItems(items, { q: 'no such term' })).toHaveLength(0);
	});

	it('filters safety, kind, audio presence and exact facets', () => {
		expect(filterCatalogItems(items, { safety: 'clear' })).toHaveLength(1);
		expect(filterCatalogItems(items, { kind: 'bumper' })).toHaveLength(1);
		expect(filterCatalogItems(items, { hasAudio: false })).toHaveLength(1);
		expect(filterCatalogItems(items, { hasAudio: true })).toHaveLength(1);
		expect(filterCatalogItems(items, { genre: 'SYNTHWAVE' })).toHaveLength(1);
		expect(filterCatalogItems(items, { label: 'Night Drive' })).toHaveLength(1);
		expect(filterCatalogItems(items, { branding: 'lunavega' })).toHaveLength(1);
		expect(filterCatalogItems(items, { creatorDid: 'did:ocme:creator:pamela' })).toHaveLength(1);
	});

	it('requires every requested tag and applies duration bounds', () => {
		expect(filterCatalogItems(items, { tags: ['night', 'synth'] })).toHaveLength(1);
		expect(filterCatalogItems(items, { tags: ['night', 'absent'] })).toHaveLength(0);
		expect(filterCatalogItems(items, { minDurationSeconds: 100 })).toHaveLength(2);
		expect(filterCatalogItems(items, { maxDurationSeconds: 100 })).toHaveLength(0);
	});
});

describe('field counts', () => {
	it('counts only defined, non-empty fields', () => {
		const items: EnrichedCatalogItem[] = [
			enrichCatalogItem(baseItem({ id: 'a' }), {
				analysis: { technical: { audioCodec: 'aac' }, safety: { status: 'clear' } },
				showrunner: { artist: 'Artist A', tags: ['one'] }
			}),
			enrichCatalogItem(baseItem({ id: 'b', name: 'b.mp4', kind: 'bumper' }), {
				inventory: { sha256: SHA_LOWER, size: 10 }
			}),
			{ ...baseItem({ id: 'c', name: 'c.mp4', kind: 'bumper' }), reasons: [], tags: [] }
		];
		const counts = countCatalogMetadataFields(items);

		expect(counts.artist).toBe(1);
		expect(counts.tags).toBe(1);
		expect(counts.safety).toBe(1);
		expect(counts.hasAudio).toBe(1);
		expect(counts.sha256).toBe(1);
		expect(counts.reasons).toBe(0);
		expect(counts.contentDid).toBe(0);
		expect(hasCatalogMetadataValue(items[1]!, 'sha256')).toBe(true);
		expect(hasCatalogMetadataValue(items[1]!, 'tags')).toBe(false);
	});
});
