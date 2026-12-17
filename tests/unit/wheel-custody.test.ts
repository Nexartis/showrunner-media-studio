// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	archiveAndPrunePublishedWheelAsync,
	prunePublishedWheelArtifacts
} from '$lib/server/disk-hygiene';

const compId = 'comp-02';
let out: string;
beforeEach(() => {
	out = mkdtempSync(join(tmpdir(), 'studio-wheel-custody-'));
	vi.stubEnv('MEDIA_STUDIO_STORAGE_CONFIG_PATH', join(out, 'storage.json'));
	vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '0');
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(out, { recursive: true, force: true });
});

function fixture(size = 1024) {
	const comp = join(out, compId);
	const media = Buffer.alloc(size, 0x31);
	const sha256 = createHash('sha256').update(media).digest('hex');
	const planDigest = 'a'.repeat(64);
	const proof = {
		schema: 'aimvs-dj-sets-delivery/v1',
		compId,
		title: 'Example',
		planDigest,
		master: { sha256, bytes: size },
		entries: []
	};
	const version = createHash('sha256').update(JSON.stringify(proof)).digest('hex');
	const dir = join(out, 'delivery-versions', compId, version);
	const filename = `dj-sets-${compId}-${version.slice(0, 12)}-broadcast.mp4`;
	const delivery = join(dir, filename);
	const master = join(comp, `dj-sets-${compId}-mastered-broadcast.mp4`);
	const record = {
		compId,
		planDigest,
		masterSha256: sha256,
		masterPath: delivery,
		phase: 'published_to_broadcaster',
		hlsStatus: 'ready',
		channelAttachStatus: 'published',
		broadcastDid: 'did:example:airing',
		playlistId: 'row',
		playlistDid: 'did:example:playlist'
	};
	const report = join(out, `mastering-report-broadcast-${compId}.json`);
	const cues = join(dir, 'cues.json');
	const state = join(out, 'broadcast-publish-state.json');
	const save = (override: Record<string, unknown> = {}) =>
		writeFileSync(
			state,
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				records: { [compId]: { ...record, ...override } }
			})
		);
	mkdirSync(comp);
	mkdirSync(dir, { recursive: true });
	writeFileSync(master, media);
	linkSync(master, delivery);
	const entry = {
		comp: compId,
		output: master,
		planDigest,
		bytes: size,
		sha256,
		mtimeMs: statSync(master).mtimeMs
	};
	writeFileSync(join(comp, 'compilation.json'), JSON.stringify({ compId, planDigest }));
	writeFileSync(join(comp, 'render-plan.json'), JSON.stringify({ digest: planDigest }));
	writeFileSync(report, JSON.stringify({ comps: [entry] }));
	writeFileSync(cues, JSON.stringify({ ...proof, version, master: { ...proof.master, filename } }));
	save();
	const retained = () => {
		expect(existsSync(master)).toBe(true);
		expect(existsSync(delivery)).toBe(true);
	};
	return { comp, master, delivery, report, cues, entry, save, retained };
}

describe('published wheel custody', () => {
	it('previews then unlinks exactly the proven pair, retaining all other versions and evidence', () => {
		const { comp, master, delivery, cues, retained } = fixture();
		const other = join(out, 'delivery-versions', compId, 'previous');
		mkdirSync(other);
		const keep = [
			join(other, 'earlier-broadcast.mp4'),
			join(comp, 'programme-audio.wav'),
			join(comp, 'dj-sets-comp-02-v2.mp4')
		];
		for (const path of keep) writeFileSync(path, 'retained');
		const expected = { freedBytes: 1024, removedFiles: [master, delivery] };
		expect(prunePublishedWheelArtifacts(out, compId, { dryRun: true })).toEqual(expected);
		retained();
		expect(prunePublishedWheelArtifacts(out, compId)).toEqual(expected);
		for (const path of keep) expect(readFileSync(path, 'utf8')).toBe('retained');
		expect(existsSync(cues)).toBe(true);
		expect(existsSync(master) || existsSync(delivery)).toBe(false);
	});

	it.each([
		{ compId: 'comp-03' },
		{ phase: 'failed' },
		{ playlistCreateUnconfirmed: true },
		{ hlsStatus: 'pending' },
		{ channelAttachStatus: 'failed' },
		{ playlistDid: null },
		{ broadcastDid: '' },
		{ masterPath: '/unrelated' },
		{ planDigest: 'b'.repeat(64) },
		{ masterSha256: 'c'.repeat(64) }
	])('preserves files for an unverified receipt %j', (patch) => {
		const { save, retained } = fixture();
		save(patch);
		expect(prunePublishedWheelArtifacts(out, compId).removedFiles).toEqual([]);
		retained();
	});

	it('keeps the master until all destinations and the current attachment agree', async () => {
		const { save, retained, master, delivery } = fixture();
		const first = {
			channelId: 'a', status: 'published', broadcastDid: 'did:webvh:test:broadcast:a'
		};
		const current = {
			channelId: 'b', status: 'published', broadcastDid: 'did:webvh:test:broadcast:b'
		};
		const receipt = { channelId: current.channelId, broadcastDid: current.broadcastDid };
		for (const destinations of [
			null, {}, [], [null], [first], [current, current],
			[{ ...first, status: 'failed' }, current],
			[{ ...first, status: 'deferred_pending_hls' }, current],
			[{ ...first, error: 'unconfirmed' }, current],
			[{ ...first, broadcastDid: 'not-a-broadcast' }, current],
			[{ ...first, channelId: '' }, current],
			[{ ...first, broadcastDid: current.broadcastDid }, current],
			[first, { ...current, broadcastDid: 'did:webvh:test:broadcast:different' }]
		]) {
			save({ ...receipt, destinations });
			expect(prunePublishedWheelArtifacts(out, compId).removedFiles).toEqual([]);
			expect((await archiveAndPrunePublishedWheelAsync(out, compId)).removedFiles).toEqual([]);
			retained();
		}
		save({ ...receipt, destinations: [first, current] });
		const pending = archiveAndPrunePublishedWheelAsync(out, compId);
		save({ ...receipt, destinations: [{ ...first, status: 'failed' }, current] });
		expect((await pending).removedFiles).toEqual([]);
		retained();
		save({ ...receipt, destinations: [first, current] });
		expect(prunePublishedWheelArtifacts(out, compId).removedFiles).toEqual([master, delivery]);
	});

	it.each(['slot', 'cues', 'report', 'missing', 'copy', 'symlink', 'bytes'])(
		'rejects invalid %s proof',
		(kind) => {
			const { comp, report, cues, master, delivery, entry, retained } = fixture();
			if (kind === 'slot')
				writeFileSync(join(comp, 'render-plan.json'), JSON.stringify({ digest: 'd'.repeat(64) }));
			if (kind === 'cues')
				writeFileSync(cues, readFileSync(cues, 'utf8').replace('Example', 'Altered'));
			if (kind === 'report') writeFileSync(report, '{');
			if (kind === 'missing') unlinkSync(join(comp, 'compilation.json'));
			if (kind === 'copy' || kind === 'symlink') {
				unlinkSync(delivery);
				if (kind === 'copy') copyFileSync(master, delivery);
				else symlinkSync(master, delivery);
			}
			if (kind === 'bytes') {
				writeFileSync(master, Buffer.alloc(entry.bytes, 0x42));
				writeFileSync(
					report,
					JSON.stringify({ comps: [{ ...entry, mtimeMs: statSync(master).mtimeMs }] })
				);
			}
			expect(prunePublishedWheelArtifacts(out, compId).removedFiles).toEqual([]);
			retained();
		}
	);

	it('does not infer permission to discard the master from a damaged archive policy', async () => {
		const { retained } = fixture();
		writeFileSync(join(out, 'storage.json'), '{');
		expect(prunePublishedWheelArtifacts(out, compId).removedFiles).toEqual([]);
		expect((await archiveAndPrunePublishedWheelAsync(out, compId)).removedFiles).toEqual([]);
		retained();
	});

	it('retains local files if the verified archive vanishes before removal', async () => {
		const { retained } = fixture();
		const path = join(out, 'archive');
		mkdirSync(path);
		writeFileSync(
			join(out, 'storage.json'),
			JSON.stringify({
				schema: 'aimvs-storage-locations/v1',
				locations: [{ path, kind: 'nas', roles: ['published_archive'], enabled: true }]
			})
		);
		const collection = join(path, 'Showrunner-Published-Wheels');
		let checks = 0;
		const result = await archiveAndPrunePublishedWheelAsync(out, compId, () => {
			if (++checks === 2) {
				const [archive] = readdirSync(collection);
				unlinkSync(join(collection, archive, `dj-sets-${compId}-mastered-broadcast.mp4`));
			}
			return true;
		});
		expect(checks).toBe(2);
		expect(result.archiveFailed).toBe(true);
		expect(result.removedFiles).toEqual([]);
		retained();
	});

	it('defers large wheels for nonblocking verification', async () => {
		const { master, delivery, retained } = fixture(2 * 1024 * 1024);
		expect(prunePublishedWheelArtifacts(out, compId).skippedAwaitingArchive).toBe(true);
		retained();
		expect((await archiveAndPrunePublishedWheelAsync(out, compId)).removedFiles).toEqual([
			master,
			delivery
		]);
	});

	it('refuses both paths when autopilot is disabled', async () => {
		const { retained } = fixture();
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '1');
		expect(prunePublishedWheelArtifacts(out, compId).removedFiles).toEqual([]);
		expect((await archiveAndPrunePublishedWheelAsync(out, compId)).removedFiles).toEqual([]);
		retained();
	});

	it.each(['render', 'receipt', 'disabled'])(
		'rechecks %s after async verification',
		async (change) => {
			const { save, retained } = fixture();
			let active = false;
			const pending = archiveAndPrunePublishedWheelAsync(out, compId, () => !active);
			if (change === 'render') active = true;
			if (change === 'receipt') save({ phase: 'failed' });
			if (change === 'disabled') vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '1');
			expect((await pending).removedFiles).toEqual([]);
			retained();
		}
	);
});
