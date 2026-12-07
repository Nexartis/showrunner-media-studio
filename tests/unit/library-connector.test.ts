// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it, vi } from 'vitest';
import {
	createLibraryConnector,
	librarySnapshotSha256,
	librarySourceUrl,
	normalizeLibraryTrack
} from '../../src/lib/server/library-connector';
const raw = {
	id: 'SOL-X018',
	revision: 3,
	title: 'Coast',
	artist: 'DJ',
	genre: 'House',
	measuredBpm: 122,
	detectedKey: 'Am',
	selectedVersionId: 'master',
	sourceSha256: 'a'.repeat(64),
	prompt: 'Exact original music prompt',
	lyrics: 'Exact words',
	generationProvenance: { provider: 'Music', prompt: 'Original', requestedSettings: { bpm: 120 } },
	versions: [
		{ id: 'original', sha256: 'a'.repeat(64), audioAvailable: true },
		{ id: 'master', sha256: 'b'.repeat(64), audioAvailable: true }
	]
};
describe('local library connector', () => {
	it('copies a recorded original source hash into the exact snapshot version before hashing', () => {
		const source = {
			...raw,
			versions: raw.versions.map((version) =>
				version.id === 'original' ? { id: 'original', audioAvailable: true } : version
			)
		};
		const ref = normalizeLibraryTrack(source, 'original').reference!;
		expect(ref.sourceSha256).toBe(raw.sourceSha256);
		expect(ref.snapshot.versions.find((version) => version.id === 'original')?.sha256).toBe(
			raw.sourceSha256
		);
		expect(librarySnapshotSha256(ref.snapshot)).toBe(ref.snapshotSha256);
		expect(source.versions.find((version) => version.id === 'original')).not.toHaveProperty(
			'sha256'
		);
	});
	it('allows an explicit historical metadata link while retaining unavailable-audio evidence', () => {
		const source = {
			...raw,
			versions: raw.versions.map((version) =>
				version.id === 'original' ? { ...version, audioAvailable: false } : version
			)
		};
		const track = normalizeLibraryTrack(source, 'original');
		expect(track.linkStatus).toBe('resolved');
		expect(track.reference?.versionId).toBe('original');
		expect(track.reference?.sourceSha256).toBe('a'.repeat(64));
		expect(
			track.reference?.snapshot.versions.find((version) => version.id === 'original')
				?.audioAvailable
		).toBe(false);
		expect(track.linkMessage).toContain('unavailable');
		expect(track.musicalContext?.warnings[0]).toContain('does not admit audio bytes');
		expect(normalizeLibraryTrack(source, 'missing').reference).toBeUndefined();
	});

	it('retains stable track and exact audio-version identity and original generation metadata', () => {
		const track = normalizeLibraryTrack(raw);
		expect(track.reference?.trackId).toBe('SOL-X018');
		expect(track.reference?.versionId).toBe('master');
		expect(track.reference?.sourceSha256).toBe('b'.repeat(64));
		expect(track.reference?.sourceRevision).toBe(3);
		expect(track.prompt).toBe(raw.prompt);
		expect(track.generationProvenance).toEqual(raw.generationProvenance);
		expect(track.metadataSources.bpm).toBe('measuredBpm');
	});
	it('does not invent hashes or silently change explicitly requested audio version', () => {
		expect(normalizeLibraryTrack(raw, 'missing').reference).toBeUndefined();
		expect(normalizeLibraryTrack({ ...raw, versions: [{ id: 'master' }] }).linkStatus).toBe(
			'unavailable'
		);
		expect(normalizeLibraryTrack(raw, 'original').reference?.sourceSha256).toBe('a'.repeat(64));
	});
	it('snapshot digest is deterministic and metadata changes invalidate it', () => {
		expect(librarySnapshotSha256({ b: 2, a: 1 })).toBe(librarySnapshotSha256({ a: 1, b: 2 }));
		expect(normalizeLibraryTrack(raw).reference?.snapshotSha256).not.toBe(
			normalizeLibraryTrack({ ...raw, prompt: 'changed' }).reference?.snapshotSha256
		);
	});
	it('refuses remote/arbitrary origin, credentials and redirect targets', () => {
		for (const url of [
			'https://evil.test',
			'http://127.0.0.1:47831/api',
			'http://u:p@127.0.0.1:47831'
		])
			expect(() => librarySourceUrl({ MEDIA_STUDIO_LIBRARY_URL: url })).toThrow();
	});
	it('reads fresh catalog, filters dynamically, and saves only separate visualRecipe under upstream CAS', async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockImplementation(async (_url, init) =>
				init?.method === 'PATCH'
					? Response.json(raw)
					: Response.json({ tracks: [raw], total: 1, catalogVersion: 'v1' })
			);
		const service = createLibraryConnector({ fetcher });
		expect((await service.list({ query: 'coast' })).tracks[0].id).toBe('SOL-X018');
		const recipe = {
			prompt: 'Visual only',
			negativePrompt: '',
			providerId: 'comfyui',
			modelId: 'registered'
		};
		await service.saveRecipe({ trackId: 'SOL-X018', expectedRevision: 3, recipe });
		const patch = fetcher.mock.calls.find(([, init]) => init?.method === 'PATCH')!;
		expect(JSON.parse(String(patch[1]?.body))).toEqual({ revision: 3, visualRecipe: recipe });
		expect(patch[1]?.redirect).toBe('error');
		const reads = fetcher.mock.calls.filter(([, init]) => init?.method !== 'PATCH');
		expect(reads.map(([url]) => new URL(String(url)).pathname)).toEqual([
			'/api/studio/catalog',
			'/api/studio/catalog'
		]);
		expect(new URL(String(reads[0][0])).searchParams.get('query')).toBe('coast');
		expect(new URL(String(reads[1][0])).searchParams.get('trackId')).toBe('SOL-X018');
	});
	it('pins historical versions and full context without downloading the oversized analysis catalog', async () => {
		const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => {
			const endpoint = new URL(String(url));
			expect(endpoint.pathname).toBe('/api/studio/catalog');
			expect(endpoint.searchParams.get('trackId')).toBe(raw.id);
			expect(endpoint.searchParams.has('query')).toBe(false);
			return Response.json({ tracks: [raw], total: 1, catalogVersion: 'grown-catalog' });
		});
		const view = await createLibraryConnector({ fetcher }).list({
			trackId: raw.id,
			versionId: 'original',
			query: 'ignored for exact identity'
		});
		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(view.tracks[0].reference?.sourceSha256).toBe('a'.repeat(64));
		expect(view.tracks[0].reference?.snapshot).toMatchObject({
			prompt: raw.prompt,
			lyrics: raw.lyrics,
			generationProvenance: raw.generationProvenance
		});
	});
	it('reports the server match count beyond the returned page without requesting dense analysis', async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValue(Response.json({ tracks: [raw], total: 202, catalogVersion: 'v2' }));
		const view = await createLibraryConnector({ fetcher }).list();
		expect(view.total).toBe(202);
		expect(view.tracks).toHaveLength(1);
		expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get('limit')).toBe('100');
	});
	it('reports an outdated library endpoint explicitly and never retries the bulk catalog', async () => {
		const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
		await expect(createLibraryConnector({ fetcher }).list()).rejects.toMatchObject({
			code: 'library_projection_unavailable',
			status: 503
		});
		expect(fetcher).toHaveBeenCalledTimes(1);
	});
	it('refuses malformed projection counts or mismatched exact identities', async () => {
		for (const result of [
			{ tracks: [raw], total: 0, catalogVersion: 'v1' },
			{ tracks: [raw], total: 1 },
			{ tracks: [{ ...raw, id: 'wrong-track' }], total: 1, catalogVersion: 'v1' }
		]) {
			const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(result));
			await expect(
				createLibraryConnector({ fetcher }).list({ trackId: raw.id })
			).rejects.toMatchObject({ code: 'library_response_invalid' });
		}
	});
	it('upstream unavailable/stale errors are explicit and sanitized', async () => {
		const unavailable = createLibraryConnector({
			fetcher: vi.fn<typeof fetch>().mockRejectedValue(new Error('private-url'))
		});
		await expect(unavailable.list()).rejects.toMatchObject({ code: 'library_unavailable' });
		const stale = createLibraryConnector({
			fetcher: vi
				.fn<typeof fetch>()
				.mockResolvedValue(new Response('private-message', { status: 409 }))
		});
		await expect(
			stale.saveRecipe({ trackId: 'x', expectedRevision: 0, recipe: null })
		).rejects.toMatchObject({ code: 'library_revision_mismatch', status: 409 });
	});
	it('pins reusable visual recipe in snapshot and visibly redacts secret keys', () => {
		const recipe = {
			prompt: 'Pinned',
			negativePrompt: '',
			providerId: 'comfyui',
			modelId: 'local'
		};
		const track = normalizeLibraryTrack({
			...raw,
			visualRecipe: recipe,
			generationProvenance: {
				...raw.generationProvenance,
				apiKey: 'never-return',
				nested: { authorization: 'never-return' }
			}
		});
		expect(track.reference?.snapshot.visualRecipe).toEqual(recipe);
		expect(JSON.stringify(track)).not.toContain('never-return');
		expect(track.redactedMetadataPaths).toHaveLength(2);
		expect(track.reference?.snapshotSha256).not.toBe(
			normalizeLibraryTrack(raw).reference?.snapshotSha256
		);
	});
});
