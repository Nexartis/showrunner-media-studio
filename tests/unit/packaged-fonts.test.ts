import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultFinishingProfile } from '$lib/finishing';
import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { loadPackagedFontAssets } from '$lib/server/quality/packaged-fonts-node';

const roots: string[] = [];
const ffmpegWithDrawtext = /\bdrawtext\b/u.test(
	spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout ?? ''
);

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('packaged finishing fonts', () => {
	it('loads only the pinned Inter files and refuses digest drift', () => {
		const fonts = loadPackagedFontAssets(resolve(process.cwd(), 'static', 'fonts'));
		expect(fonts.fontFiles).toEqual({
			Inter: expect.stringMatching(/inter-400-normal\.ttf$/u),
			'Inter:400': expect.stringMatching(/inter-400-normal\.ttf$/u),
			'Inter:700': expect.stringMatching(/inter-700-normal\.ttf$/u)
		});
		expect(fonts.captionsFontFile).toBe(fonts.fontFiles['Inter:400']);
		expect(fonts.captionsFontFamily).toBe('Inter');
	});

	it.skipIf(!ffmpegWithDrawtext)(
		'renders a real text-overlay delivery with the packaged bold font',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-packaged-font-'));
			roots.push(root);
			const fonts = loadPackagedFontAssets(resolve(process.cwd(), 'static', 'fonts'));
			const store = createLocalSqliteControlPlaneStore({
				path: join(root, 'control-plane.db'),
				artifactRoot: join(root, 'artifacts'),
				fontFiles: fonts.fontFiles,
				captionsFontFile: fonts.captionsFontFile,
				captionsFontFamily: fonts.captionsFontFamily,
				mediaProcessTimeoutMs: 120_000
			});
			const finishing = createDefaultFinishingProfile();
			finishing.output = { ...finishing.output!, normalizeAudio: true };
			finishing.overlays = [
				{
					kind: 'text',
					id: 'packaged-font-proof',
					content: 'AIMVS MEDIA STUDIO',
					fontFamily: 'Inter',
					fontWeight: 700,
					fontSizePixels: 72,
					color: '#ffffff',
					align: 'center',
					anchor: 'center',
					margin: 0.05,
					opacity: 1,
					timing: { startSeconds: 0, endSeconds: 8, fadeInSeconds: 0, fadeOutSeconds: 0 }
				}
			];
			const job = store.createFixtureGenerationJob({
				id: 'packaged-font-job',
				projectId: 'packaged-font-project',
				briefRevision: 1,
				prompt: 'Render the approved AIMVS title with the packaged production font.',
				resolution: '1080p',
				aspectRatio: '16:9',
				durationSeconds: 8,
				finishing,
				specDigest: 'a'.repeat(64),
				submittedBy: 'packaged-font-test',
				authorityDecisionId: 'decision-packaged-font-test'
			});

			const ready = await store.processFixtureGenerationJob(job.id);
			expect(ready.status, JSON.stringify(ready.quality?.findings)).toBe('ready_for_review');
			expect(ready.deliveryArtifact?.sha256).not.toBe(ready.rawArtifact?.sha256);
			expect(ready.quality?.finishingManifest?.command.join(' ')).toContain(
				'drawtext=fontfile=FONT_2.ttf'
			);
			store.close();
		},
		120_000
	);
});
