// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	OMARCHY_MEDIA_SIDECAR_SCHEMA_V1,
	omarchyMediaSidecarPathFor,
	writeOmarchyMediaSidecarAtomic
} from '../../src/lib/server/omarchy-media-sidecar.ts';

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe('Showrunner Media Studio .omarchy-media.json sidecar emission', () => {
	it('writes valid omarchy.media-sidecar/v1 JSON atomically alongside 0400 read-only delivery masters', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'showrunner-sidecar-'));
		tempDirs.push(dir);
		const mp4Path = join(dir, 'delivery-master.mp4');
		const payload = Buffer.from('showrunner-delivery-master-bytes-v1');
		writeFileSync(mp4Path, payload);
		chmodSync(mp4Path, 0o400);
		const expectedSha = createHash('sha256').update(payload).digest('hex');

		const { sidecarPath, sidecar } = await writeOmarchyMediaSidecarAtomic(mp4Path, {
			sha256: expectedSha,
			durationSeconds: 24.0,
			mimeType: 'video/mp4',
			title: 'Channel 10 Bumper Delivery',
			projectSlug: 'Showrunner Night 10',
			takeGroupId: 'tg_job_01',
			takeNumber: 1,
			width: 1920,
			height: 1080,
			fpsNum: 24,
			fpsDen: 1,
			videoCodec: 'h264',
			audioCodec: 'aac',
			integratedLufs: -14.0,
			truePeakDbtp: -1.0,
			tags: ['showrunner-delivery'],
			crateHints: ['showrunner-media-studio']
		});

		expect(sidecarPath).toBe(omarchyMediaSidecarPathFor(mp4Path));
		expect(existsSync(sidecarPath)).toBe(true);
		if (process.platform !== 'win32') {
			expect(statSync(sidecarPath).mode & 0o777).toBe(0o644);
		}
		const parsed = JSON.parse(readFileSync(sidecarPath, 'utf8'));
		expect(parsed).toEqual(sidecar);
		expect(parsed.schema).toBe(OMARCHY_MEDIA_SIDECAR_SCHEMA_V1);
		expect(parsed.v).toBe(1);
		expect(parsed.asset.sha256).toBe(expectedSha);
		expect(parsed.asset.size_bytes).toBe(payload.length);
		expect(parsed.lineage.studio_app).toBe('showrunner-media-studio');
		expect(parsed.lineage.project_slug).toBe('showrunner-night-10');
		expect(parsed.provenance.share_with_showrunners_default).toBe(false);

		await expect(
			writeOmarchyMediaSidecarAtomic(mp4Path, {
				sha256: '0'.repeat(64),
				durationSeconds: 10,
				title: 'Mismatch',
				projectSlug: 'showrunner'
			})
		).rejects.toThrow(/sha256 mismatch/i);
	});
});
