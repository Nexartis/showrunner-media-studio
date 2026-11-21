// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

const cleanup: Array<() => void> = [];
afterEach(() => {
	for (const dispose of cleanup.splice(0).reverse()) dispose();
});

function wavFixture() {
	const sampleRate = 8000,
		samples = sampleRate * 2;
	const bytes = Buffer.alloc(44 + samples * 2);
	bytes.write('RIFF');
	bytes.writeUInt32LE(bytes.length - 8, 4);
	bytes.write('WAVEfmt ', 8);
	bytes.writeUInt32LE(16, 16);
	bytes.writeUInt16LE(1, 20);
	bytes.writeUInt16LE(1, 22);
	bytes.writeUInt32LE(sampleRate, 24);
	bytes.writeUInt32LE(sampleRate * 2, 28);
	bytes.writeUInt16LE(2, 32);
	bytes.writeUInt16LE(16, 34);
	bytes.write('data', 36);
	bytes.writeUInt32LE(samples * 2, 40);
	for (let i = 0; i < samples; i++)
		bytes.writeInt16LE(
			Math.round(Math.sin((i * Math.PI * 2 * 440) / sampleRate) * 10000),
			44 + i * 2
		);
	return bytes;
}

it('exposes source-bound detailed audio without mutating the recording or draft and refuses unrelated projects/ranges', async () => {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-mcp-audio-detail-'));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const sourcePath = join(root, 'recording.wav');
	writeFileSync(sourcePath, wavFixture());
	const sourceDigest = createHash('sha256').update(readFileSync(sourcePath)).digest('hex');
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control.db'),
		sourceRoots: [root]
	});
	cleanup.push(() => store.close());
	const options = {
		store,
		sourceSha: 'a'.repeat(40),
		sourceRoots: [root],
		artifactRoot: join(root, 'artifacts')
	};
	const app = createMediaStudioMcpApplication({ ...options, tenantRef: 'timing-qa' });
	const imported = await app.mediaDjMixAudioImport({
		projectId: 'timing-test',
		title: 'Timing test',
		artist: 'QA',
		sourcePath
	});
	const before = await app.mediaDjMixDraftGet({ projectId: 'timing-test' });
	const result = await app.mediaDjMixAudioDetail({
		projectId: 'timing-test',
		startSeconds: 0.125,
		endSeconds: 1.125
	});
	expect(result.detail.sourceSha256).toBe(sourceDigest);
	expect(result.detail.hopSeconds).toBe(0.01);
	expect(result.detail.startSeconds).toBe(0.125);
	expect(result.detail.frames.length).toBe(100);
	expect(result.detail.frames[0].timeSeconds).toBe(0.125);
	expect((await app.mediaDjMixDraftGet({ projectId: 'timing-test' })).record).toEqual(
		before.record
	);
	expect(imported.record.revision).toBe(1);
	expect(createHash('sha256').update(readFileSync(sourcePath)).digest('hex')).toBe(sourceDigest);
	for (const [startSeconds, endSeconds] of [
		[-1, 1],
		[1, 1],
		[0, 121],
		[0, 3],
		[Number.NaN, 1]
	]) {
		await expect(
			app.mediaDjMixAudioDetail({ projectId: 'timing-test', startSeconds, endSeconds })
		).rejects.toMatchObject({ code: 'audio_detail_range_invalid' });
	}
	const otherTenant = createMediaStudioMcpApplication({
		...options,
		tenantRef: 'unrelated-tenant'
	});
	await expect(
		otherTenant.mediaDjMixAudioDetail({ projectId: 'timing-test', startSeconds: 0, endSeconds: 1 })
	).rejects.toThrow();
}, 30000);
