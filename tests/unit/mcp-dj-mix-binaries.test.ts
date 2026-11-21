// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

it('honors configured media executables rather than silently using the GUI process PATH', async () => {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-mcp-binaries-'));
	const sourcePath = join(root, 'recording.wav');
	const bytes = Buffer.alloc(44 + 1600);
	bytes.write('RIFF');
	bytes.writeUInt32LE(bytes.length - 8, 4);
	bytes.write('WAVEfmt ', 8);
	bytes.writeUInt32LE(16, 16);
	bytes.writeUInt16LE(1, 20);
	bytes.writeUInt16LE(1, 22);
	bytes.writeUInt32LE(8000, 24);
	bytes.writeUInt32LE(16000, 28);
	bytes.writeUInt16LE(2, 32);
	bytes.writeUInt16LE(16, 34);
	bytes.write('data', 36);
	bytes.writeUInt32LE(1600, 40);
	writeFileSync(sourcePath, bytes);
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control.db'),
		sourceRoots: [root]
	});
	const options = {
		store,
		sourceSha: 'a'.repeat(40),
		tenantRef: 'fixture',
		artifactRoot: join(root, 'artifacts'),
		sourceRoots: [root]
	};
	try {
		const missingProbe = join(root, 'configured-ffprobe-unavailable');
		const configuredProbe = createMediaStudioMcpApplication({
			...options,
			environment: { MEDIA_STUDIO_FFPROBE_PATH: missingProbe }
		});
		await expect(
			configuredProbe.mediaDjMixAudioImport({
				projectId: 'probe-refused',
				title: 'Probe test',
				artist: 'QA',
				sourcePath
			})
		).rejects.toThrow(missingProbe);
		expect(store.getProject('probe-refused')).toBeUndefined();

		const baseline = createMediaStudioMcpApplication(options);
		await baseline.mediaDjMixAudioImport({
			projectId: 'recording',
			title: 'Recording',
			artist: 'QA',
			sourcePath
		});
		const before = await baseline.mediaDjMixDraftGet({ projectId: 'recording' });
		const missingDecoder = join(root, 'configured-ffmpeg-unavailable');
		const configuredDecoder = createMediaStudioMcpApplication({
			...options,
			environment: { MEDIA_STUDIO_FFMPEG_PATH: missingDecoder }
		});
		await expect(
			configuredDecoder.mediaDjMixAudioAnalyze({ projectId: 'recording', expectedRevision: 1 })
		).rejects.toMatchObject({
			code: 'audio_analysis_process_failed',
			message: expect.stringContaining(missingDecoder)
		});
		await expect(
			configuredDecoder.mediaDjMixAudioDetail({
				projectId: 'recording',
				startSeconds: 0,
				endSeconds: 0.05
			})
		).rejects.toMatchObject({
			code: 'audio_detail_process_failed',
			message: expect.stringContaining(missingDecoder)
		});
		expect((await baseline.mediaDjMixDraftGet({ projectId: 'recording' })).record).toEqual(
			before.record
		);
	} finally {
		store.close();
		rmSync(root, { recursive: true, force: true });
	}
});
