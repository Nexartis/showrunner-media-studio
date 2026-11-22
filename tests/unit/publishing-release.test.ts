// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node';
import { createPublishingReleaseService } from '../../src/lib/server/publishing-release';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];
afterEach(() => {
	for (const store of stores.splice(0)) store.close();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'publishing-release-'));
	roots.push(root);
	const privateRoot = join(root, 'private-operator-folder');
	mkdirSync(privateRoot);
	const asset = (name: string, bytes: Buffer) => {
		writeFileSync(join(privateRoot, name), bytes);
		return {
			relativePath: name,
			sha256: createHash('sha256').update(bytes).digest('hex'),
			bytes: bytes.length
		};
	};
	const image = asset(
		'cover.png',
		Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSuoAAAAASUVORK5CYII=',
			'base64'
		)
	);
	const wav = Buffer.alloc(44 + 4 * 48);
	wav.write('RIFF');
	wav.writeUInt32LE(wav.length - 8, 4);
	wav.write('WAVEfmt ', 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(2, 22);
	wav.writeUInt32LE(48000, 24);
	wav.writeUInt32LE(192000, 28);
	wav.writeUInt16LE(4, 32);
	wav.writeUInt16LE(16, 34);
	wav.write('data', 36);
	wav.writeUInt32LE(wav.length - 44, 40);
	const audio = asset('master.wav', wav);
	const release = {
		schema: 'showrunner-publishing-release/v1',
		releaseId: 'fixture-album',
		destination: 'aethrmusik',
		artistHandle: 'fixture-artist',
		artist: 'Fixture Artist',
		title: 'Private release review',
		albumArtwork: image,
		tracks: [
			{
				order: 1,
				title: 'Una pequeña luz',
				artist: 'Fixture Artist',
				genre: 'Electronic',
				tags: ['coastal'],
				description: { en: 'A synthetic review fixture.', es: 'Una prueba sintética.' },
				source: {
					trackId: 'source-1',
					versionId: 'master-1',
					masterSha256: audio.sha256,
					snapshotSha256: 'a'.repeat(64)
				},
				audio: { ...audio, durationSeconds: 0.001 },
				artwork: image,
				review: { listening: 'pending', rights: 'pending', explicit: 'pending' }
			}
		]
	};
	const packagePath = join(privateRoot, 'release-review.json');
	const writePackage = (value: unknown = release) =>
		writeFileSync(packagePath, JSON.stringify(value));
	writePackage();
	const database = join(root, 'releases.db');
	const store = createLocalSqliteControlPlaneStore({ path: database });
	stores.push(store);
	return {
		root,
		privateRoot,
		packagePath,
		release,
		writePackage,
		database,
		store,
		service: createPublishingReleaseService(store, 'publishing-test', [root])
	};
}

describe('publishing delivery', () => {
	it('binds a path-free handoff to saved approvals, revision and freshly checked bytes', async () => {
		const { service, packagePath, release } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		const args = {
			projectId: first.record.projectId,
			expectedRevision: 1,
			destination: 'soundcloud'
		};
		await expect(service.prepareHandoff(args)).rejects.toMatchObject({
			code: 'publishing_handoff_blocked'
		});
		const fresh = fixture();
		fresh.writePackage({
			...release,
			review: { metadata: 'approved' },
			albumArtwork: { ...release.albumArtwork, review: 'approved' },
			tracks: release.tracks.map((track) => ({
				...track,
				explicit: false,
				artwork: { ...track.artwork, review: 'approved' },
				review: {
					metadata: 'approved',
					listening: 'approved',
					explicit: 'approved',
					rights: 'approved'
				}
			}))
		});
		const approved = await fresh.service.importPackage({
			packagePath: fresh.packagePath,
			expectedRevision: 0
		});
		const next = { ...args, projectId: approved.record.projectId };
		const result = await fresh.service.prepareHandoff(next);
		expect(result).toMatchObject({
			destination: 'soundcloud',
			delivery: 'ordered-release',
			releaseRevision: 1,
			releaseSha256: approved.releaseSha256,
			metadata: { destination: 'soundcloud' }
		});
		expect(JSON.stringify(result)).not.toContain(fresh.privateRoot);
		expect(JSON.stringify(result)).not.toContain('master.wav');
		expect(
			(await fresh.service.prepareHandoff({ ...next, destination: 'mixcloud' })).delivery
		).toBe('individual-tracks');
		await expect(
			fresh.service.prepareHandoff({ ...next, expectedRevision: 2 })
		).rejects.toMatchObject({ code: 'publishing_revision_conflict' });
		writeFileSync(join(fresh.privateRoot, 'master.wav'), 'changed');
		await expect(fresh.service.prepareHandoff(next)).rejects.toMatchObject({
			code: 'publishing_media_changed'
		});
	});

	it('preserves the countdown and gates the public album, caption and replay on observations', async () => {
		const { service, packagePath } = fixture();
		const { record } = await service.importPackage({ packagePath, expectedRevision: 0 });
		const { projectId } = record;
		const album = 'https://aethrmusik.com/release/fixture-album';
		const teaser = 'https://aethrmusik.com/premiere/7b666081-b3de-4bfe-a12b-05c2608b4265';
		const channel = 'https://example.com/channel';
		const programSha256 = 'a'.repeat(64);
		const observe = (
			evidence: unknown,
			expectedRevision = service.get(projectId).record.revision
		) => service.recordLaunchEvidence({ projectId, expectedRevision, evidence });
		const staged = observe({
			step: 'album-staged',
			url: album,
			observedAt: '2025-01-06T00:30:00Z'
		});
		const scheduled = {
			step: 'teaser-scheduled',
			url: teaser,
			observedAt: '2025-01-05T16:35:00-08:00',
			scheduledAt: '2025-01-05T17:00:00-08:00'
		};
		const saved = observe(scheduled);
		expect(
			observe({ ...scheduled, scheduledAt: '2025-01-06T01:00:00Z' }, staged.record.revision)
		).toEqual(saved);
		expect(() => observe({ ...scheduled, scheduledAt: '2025-01-06T01:05:00Z' })).toThrow(
			'already recorded'
		);
		expect(() => observe({ ...scheduled, url: teaser + '?private=1' })).toThrow();
		expect(() =>
			observe({
				step: 'teaser-thumbnail-checked',
				url: teaser + '-different',
				observedAt: '2025-01-06T00:40:00Z',
				thumbnailSha256: 'b'.repeat(64)
			})
		).toThrow('same teaser countdown');
		observe({
			step: 'teaser-thumbnail-checked',
			url: teaser,
			observedAt: '2025-01-06T00:40:00Z',
			thumbnailSha256: 'b'.repeat(64)
		});
		const released = { step: 'album-public', url: album, observedAt: '2025-01-06T01:02:00Z' };
		expect(() => observe(released)).toThrow('Channel playing the set');
		const live = {
			step: 'channel-on-air',
			url: channel,
			observedAt: '2025-01-06T01:01:00Z',
			programSha256
		};
		expect(() => observe({ ...live, observedAt: '2025-01-06T00:59:00Z' })).toThrow('at or after');
		observe(live);
		expect(() => observe({ ...released, url: album + '-wrong' })).toThrow('same album');
		observe(released);
		const caption = {
			step: 'teaser-caption-checked',
			url: teaser,
			observedAt: '2025-01-06T01:03:00Z',
			albumUrl: album
		};
		expect(() => observe({ ...caption, albumUrl: album + '-wrong' })).toThrow('working album link');
		observe(caption);
		const replay = {
			step: 'replay-public',
			url: 'https://aethrmusik.com/musicvideos#/watch/cb7489e8-1b02-4e3c-8c19-40e778fd7c37',
			observedAt: '2025-01-06T02:30:00Z',
			programSha256
		};
		expect(() => observe(replay)).toThrow('Channel screening ended');
		observe({ step: 'channel-ended', url: channel, observedAt: '2025-01-06T02:08:00Z' });
		expect(() => observe({ ...replay, programSha256: 'c'.repeat(64) })).toThrow('same film master');
		expect(observe(replay).launchEvidence).toHaveLength(8);
	});
});

describe('publishing release preparation', () => {
	it('imports custody, replays a lost response and preserves pending reviews across restart', async () => {
		const { service, packagePath, database, root } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		expect(first.record).toMatchObject({ projectId: 'publishing-fixture-album', revision: 1 });
		expect(first.record.sha256).toMatch(/^[a-f0-9]{64}$/);
		expect(first.release.tracks[0].review).toMatchObject({
			listening: 'pending',
			rights: 'pending',
			explicit: 'pending'
		});
		expect((await service.importPackage({ packagePath, expectedRevision: 0 })).record).toEqual(
			first.record
		);
		const restarted = createLocalSqliteControlPlaneStore({ path: database });
		stores.push(restarted);
		const reopened = createPublishingReleaseService(restarted, 'publishing-test', [root]);
		expect(reopened.get(first.record.projectId).record).toEqual(first.record);
		expect(reopened.list()).toHaveLength(1);
		expect(reopened.get(first.record.projectId).release).toEqual(first.release);
	});

	it('rejects a nonzero first revision before creating a project and recovers an empty owned project', async () => {
		const { service, packagePath, store } = fixture();
		await expect(service.importPackage({ packagePath, expectedRevision: 1 })).rejects.toMatchObject(
			{
				code: 'publishing_revision_conflict',
				status: 409
			}
		);
		expect(store.getProject('publishing-fixture-album')).toBeUndefined();
		store.createProject({
			id: 'publishing-fixture-album',
			tenantRef: 'publishing-test',
			name: 'Interrupted project creation'
		});
		expect(
			(await service.importPackage({ packagePath, expectedRevision: 0 })).record.revision
		).toBe(1);
	});

	it('refuses a same-content reimport from a different package directory', async () => {
		const { service, packagePath, privateRoot, root } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		const secondLocation = join(root, 'relocated-release');
		cpSync(privateRoot, secondLocation, { recursive: true });
		await expect(
			service.importPackage({
				packagePath: join(secondLocation, 'release-review.json'),
				expectedRevision: 1
			})
		).rejects.toMatchObject({ code: 'publishing_package_location_changed', status: 409 });
		expect(service.get(first.record.projectId).record).toEqual(first.record);
	});

	it('refuses a stale review without replacing a later metadata revision', async () => {
		const { service, packagePath } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		const changed = structuredClone(first.release);
		changed.title = 'Reviewed album title';
		const next = await service.save({
			projectId: first.record.projectId,
			expectedRevision: 1,
			release: changed
		});
		expect(next.record.revision).toBe(2);
		const stale = structuredClone(first.release);
		stale.title = 'Stale overwrite';
		await expect(
			service.save({ projectId: first.record.projectId, expectedRevision: 1, release: stale })
		).rejects.toMatchObject({ status: 409 });
		expect(service.get(first.record.projectId).release.title).toBe('Reviewed album title');
	});

	it('keeps the imported source and destination account fixed during metadata review', async () => {
		const { service, packagePath } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		for (const change of ['source', 'artistHandle'] as const) {
			const changed = structuredClone(first.release);
			if (change === 'source') changed.tracks[0].source.trackId = 'substituted-source';
			else changed.artistHandle = 'another-account';
			await expect(
				service.save({
					projectId: first.record.projectId,
					expectedRevision: first.record.revision,
					release: changed
				})
			).rejects.toMatchObject({ status: 409 });
			expect(service.get(first.record.projectId).record).toEqual(first.record);
		}
	});

	it('keeps releases isolated by tenant and preserves an existing project draft kind', async () => {
		const { service, packagePath, store, root } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		const foreign = createPublishingReleaseService(store, 'another-tenant', [root]);
		expect(foreign.list()).toEqual([]);
		expect(() => foreign.get(first.record.projectId)).toThrow();
		await expect(foreign.importPackage({ packagePath, expectedRevision: 0 })).rejects.toMatchObject(
			{
				status: 403
			}
		);

		const another = fixture();
		another.store.createProject({
			id: 'publishing-fixture-album',
			tenantRef: 'publishing-test',
			name: 'Existing project'
		});
		const prior = another.store.appendImmutableSpec({
			projectId: 'publishing-fixture-album',
			schema: 'aimvs-dj-mix-draft/v1',
			spec: { title: 'Existing DJ draft' }
		});
		await expect(
			another.service.importPackage({ packagePath: another.packagePath, expectedRevision: 1 })
		).rejects.toMatchObject({ status: 409 });
		expect(another.store.getLatestSpec('publishing-fixture-album')).toEqual(prior);
	});

	it('rejects changed audio bytes before import or metadata export', async () => {
		const { service, packagePath, privateRoot } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		const path = join(privateRoot, 'master.wav');
		const altered = readFileSync(path);
		altered[altered.length - 1] = 1;
		writeFileSync(path, altered);
		await expect(service.importPackage({ packagePath, expectedRevision: 1 })).rejects.toMatchObject(
			{
				status: 409
			}
		);
		await expect(service.exportMetadata(first.record.projectId)).rejects.toMatchObject({
			status: 409
		});
	});

	it('refuses path escape, mismatched master identity and unrecognized release fields', async () => {
		const { service, packagePath, release, writePackage } = fixture();
		for (const invalid of [
			{
				...release,
				tracks: release.tracks.map((track) => ({
					...track,
					audio: { ...track.audio, relativePath: '../master.wav' }
				}))
			},
			{
				...release,
				tracks: release.tracks.map((track) => ({
					...track,
					source: { ...track.source, masterSha256: 'b'.repeat(64) }
				}))
			},
			{ ...release, accessToken: 'fixture-invalid-import-token' }
		]) {
			writePackage(invalid);
			await expect(service.importPackage({ packagePath, expectedRevision: 0 })).rejects.toThrow();
			expect(service.list()).toEqual([]);
		}
	});

	it('rejects ambiguous ordering, repeated source tracks and private paths in public copy', async () => {
		const { service, packagePath, release, writePackage } = fixture();
		for (const invalid of [
			{
				...release,
				tracks: release.tracks.map((track) => ({ ...track, order: 2 }))
			},
			{
				...release,
				tracks: [release.tracks[0], { ...release.tracks[0], order: 2 }]
			},
			{
				...release,
				tracks: release.tracks.map((track) => ({
					...track,
					description: { en: 'Evidence at /Users/operator/private.json', es: '' }
				}))
			}
		]) {
			writePackage(invalid);
			await expect(
				service.importPackage({ packagePath, expectedRevision: 0 })
			).rejects.toMatchObject({
				code: 'publishing_release_invalid',
				status: 400
			});
			expect(service.list()).toEqual([]);
		}
	});

	it('allows a public release link in descriptions while refusing Windows filesystem paths', async () => {
		const { service, release, packagePath, writePackage } = fixture();
		writePackage({
			...release,
			description: { en: 'Follow the album at https://aethrmusik.com/', es: '' }
		});
		const imported = await service.importPackage({ packagePath, expectedRevision: 0 });
		expect(imported.release.description.en).toContain('https://aethrmusik.com/');
		await expect(
			service.save({
				projectId: imported.record.projectId,
				expectedRevision: 1,
				release: {
					...imported.release,
					description: { en: 'Private evidence C:\\Users\\operator\\session.json', es: '' }
				}
			})
		).rejects.toMatchObject({ code: 'publishing_release_invalid' });
	});

	it('exports reviewed copy without private paths, source bindings or invented publication state', async () => {
		const { service, packagePath, privateRoot } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		const metadata = await service.exportMetadata(first.record.projectId);
		const text = JSON.stringify(metadata);
		expect(text).toContain('Una pequeña luz');
		expect(text).toContain('Una prueba sintética.');
		for (const privateValue of [privateRoot, 'masterSha256', 'snapshotSha256', 'relativePath'])
			expect(text).not.toContain(privateValue);
		expect(text).not.toMatch(/"(?:published|connected)"\s*:\s*true/);
	});

	it('requires a real calendar date and a recorded explicit flag before approving it', async () => {
		const { service, release, packagePath, writePackage } = fixture();
		for (const releaseDate of ['2026-99-99', '2025-02-29', '2026-04-31']) {
			writePackage({ ...release, releaseDate });
			await expect(
				service.importPackage({ packagePath, expectedRevision: 0 })
			).rejects.toMatchObject({
				code: 'publishing_release_invalid'
			});
		}
		writePackage({
			...release,
			tracks: release.tracks.map((track) => ({
				...track,
				review: { ...track.review, explicit: 'approved' }
			}))
		});
		await expect(service.importPackage({ packagePath, expectedRevision: 0 })).rejects.toMatchObject(
			{
				code: 'publishing_release_invalid'
			}
		);
		writePackage({ ...release, releaseDate: '2024-02-29' });
		expect(
			(await service.importPackage({ packagePath, expectedRevision: 0 })).release.releaseDate
		).toBe('2024-02-29');
	});

	it('invalidates album and track metadata approval when their public copy changes', async () => {
		const { service, packagePath } = fixture();
		const first = await service.importPackage({ packagePath, expectedRevision: 0 });
		const explicit = structuredClone(first.release);
		explicit.tracks[0].explicit = false;
		const described = await service.save({
			projectId: first.record.projectId,
			expectedRevision: first.record.revision,
			release: explicit
		});
		const approved = structuredClone(described.release);
		approved.review.metadata = 'approved';
		approved.albumArtwork.review = 'approved';
		approved.tracks[0].artwork.review = 'approved';
		approved.tracks[0].review = {
			listening: 'approved',
			rights: 'approved',
			explicit: 'approved',
			metadata: 'approved'
		};
		const ready = await service.save({
			projectId: first.record.projectId,
			expectedRevision: described.record.revision,
			release: approved
		});
		expect(ready.readiness.ready).toBe(true);
		const edited = structuredClone(ready.release);
		edited.title = 'An edited album title';
		edited.tracks[0].title = 'An edited song title';
		const needsReview = await service.save({
			projectId: first.record.projectId,
			expectedRevision: ready.record.revision,
			release: edited
		});
		expect(needsReview.readiness.ready).toBe(false);
		expect(needsReview.release.review.metadata).toBe('pending');
		expect(needsReview.release.tracks[0].review.metadata).toBe('pending');
		expect(needsReview.release.tracks[0].review.listening).toBe('approved');
	});
});

describe('publishing artwork review', () => {
	it('pins the price, saves a ready take beside the current cover, and selects it only on approval', async () => {
		const { store, root, privateRoot, packagePath } = fixture();
		const bytes = Buffer.from('synthetic normalized artwork');
		const starts: string[] = [];
		const service = createPublishingReleaseService(store, 'publishing-test', [root], {
			async quote(artist, prompt) {
				expect(artist).toBe('fixture-artist');
				expect(prompt).toBe('An original artwork direction');
				return {
					quoteId: 'private-quote',
					expiresAt: '2099-01-01T00:00:00Z',
					model: 'Seedream',
					credits: 4
				};
			},
			async start(id) {
				starts.push(id);
				return 'private-job';
			},
			async status(id, size) {
				expect(id).toBe('private-job');
				expect(size).toBe(3000);
				return { state: 'ready', bytes };
			}
		});
		const initial = await service.importPackage({ packagePath, expectedRevision: 0 });
		const projectId = initial.record.projectId;
		const quoted = await service.quoteArtwork({
			projectId,
			expectedRevision: 1,
			slot: 0,
			prompt: 'An original artwork direction'
		});
		const id = quoted.artworkTakes[0].id;
		expect(quoted.artworkTakes[0]).toMatchObject({ slot: 0, state: 'quoted', credits: 4 });
		expect(JSON.stringify(quoted)).not.toContain('private-quote');
		await expect(
			service.startArtwork({ projectId, expectedRevision: 2, slot: 0, takeId: id, credits: 5 })
		).rejects.toMatchObject({ code: 'publishing_artwork_quote_changed' });
		expect(starts).toEqual([]);
		const started = await service.startArtwork({
			projectId,
			expectedRevision: 2,
			slot: 0,
			takeId: id,
			credits: 4
		});
		expect(starts).toEqual(['private-quote']);
		const output = await service.pollArtwork({
			projectId,
			expectedRevision: started.record.revision,
			slot: 0,
			takeId: id
		});
		expect(output.release.albumArtwork).toEqual(initial.release.albumArtwork);
		expect(output.artworkTakes[0]).toMatchObject({
			state: 'ready',
			preview: expect.stringContaining('artwork-takes')
		});
		const promoted = await service.approveArtwork({
			projectId,
			expectedRevision: output.record.revision,
			slot: 0,
			takeId: id
		});
		expect(promoted.release.albumArtwork.review).toBe('approved');
		expect(promoted.release.albumArtwork.sha256).toBe(
			createHash('sha256').update(bytes).digest('hex')
		);
		expect(readFileSync(join(privateRoot, initial.release.albumArtwork.relativePath))).not.toEqual(
			bytes
		);
		expect(promoted.artworkTakes.find((take) => take.model === 'Original cover')?.sha256).toBe(
			initial.release.albumArtwork.sha256
		);
		expect(promoted.release.tracks[0]).toEqual(initial.release.tracks[0]);
	});

	it('records uncertain submissions and retries the same quoted take without losing other reviews', async () => {
		const { store, root, packagePath } = fixture();
		const attempts: string[] = [];
		const service = createPublishingReleaseService(store, 'publishing-test', [root], {
			async quote() {
				return {
					quoteId: 'same-quote',
					expiresAt: '2099-01-01T00:00:00Z',
					model: 'Seedream',
					credits: 4
				};
			},
			async start(quote) {
				attempts.push(quote);
				if (attempts.length === 1) throw Error('uncertain response');
				return 'job';
			},
			async status() {
				return { state: 'processing' };
			}
		});
		const initial = await service.importPackage({ packagePath, expectedRevision: 0 });
		const projectId = initial.record.projectId;
		const approved = await service.approveArtwork({ projectId, expectedRevision: 1, slot: 0 });
		const quoted = await service.quoteArtwork({
			projectId,
			expectedRevision: approved.record.revision,
			slot: 1,
			prompt: 'An original artwork direction'
		});
		const takeId = quoted.artworkTakes.find((take) => take.slot === 1)!.id;
		await expect(
			service.startArtwork({
				projectId,
				expectedRevision: quoted.record.revision,
				slot: 1,
				takeId,
				credits: 4
			})
		).rejects.toThrow('uncertain response');
		const recovery = service.get(projectId);
		expect(recovery.artworkTakes.find((take) => take.id === takeId)?.state).toBe('starting');
		const result = await service.startArtwork({
			projectId,
			expectedRevision: recovery.record.revision,
			slot: 1,
			takeId,
			credits: 4
		});
		expect(attempts).toEqual(['same-quote', 'same-quote']);
		expect(result.release.albumArtwork.review).toBe('approved');
		expect(result.release.tracks[0].artwork.review).toBe('pending');
	});
});
