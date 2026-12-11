// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { FONT_FAMILIES, createDefaultFinishingProfile } from '$lib/finishing';
import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { loadPackagedFontAssets } from '$lib/server/quality/packaged-fonts-node';

const roots: string[] = [];
const packagedFontRoot = resolve(process.cwd(), 'static', 'fonts');

function clonePackagedFonts(): string {
	const root = mkdtempSync(join(tmpdir(), 'media-studio-packaged-fonts-'));
	roots.push(root);
	cpSync(packagedFontRoot, root, { recursive: true });
	return root;
}

const ffmpegWithDrawtext = /\bdrawtext\b/u.test(
	spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout ?? ''
);

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('packaged finishing fonts', () => {
	it('pins all 48 packaged faces under catalog-label keys', () => {
		const fonts = loadPackagedFontAssets(packagedFontRoot);
		const expectedKeys = FONT_FAMILIES.flatMap((family) => [
			family.label,
			`${family.label}:400`,
			`${family.label}:700`,
			`${family.label}:400:italic`,
			`${family.label}:700:italic`
		]);
		expect(Object.keys(fonts.fontFiles).sort()).toEqual(expectedKeys.sort());
		expect(Object.keys(fonts.fontFiles)).toHaveLength(60);

		for (const family of FONT_FAMILIES) {
			const regular = fonts.fontFiles[family.label];
			expect(regular).toMatch(new RegExp(`${family.id}-400-normal\\.ttf$`, 'u'));
			expect(fonts.fontFiles[`${family.label}:400`]).toBe(regular);
			expect(fonts.fontFiles[`${family.label}:700`]).toMatch(
				new RegExp(`${family.id}-700-normal\\.ttf$`, 'u')
			);
			expect(fonts.fontFiles[`${family.label}:400:italic`]).toMatch(
				new RegExp(`${family.id}-400-italic\\.ttf$`, 'u')
			);
			expect(fonts.fontFiles[`${family.label}:700:italic`]).toMatch(
				new RegExp(`${family.id}-700-italic\\.ttf$`, 'u')
			);
		}

		expect(fonts.captionsFontFile).toBe(fonts.fontFiles['Inter:400']);
		expect(fonts.captionsFontFamily).toBe('Inter');
	});

	it('keeps the Noto Sans Thai fallback out of the editor catalog', () => {
		const fonts = loadPackagedFontAssets(packagedFontRoot);
		expect(FONT_FAMILIES).toHaveLength(12);
		expect(Object.values(fonts.fontFiles).some((path) => path.endsWith('noto-sans-thai-variable.ttf'))).toBe(
			false
		);
	});

	it('refuses a digest drift by name', () => {
		const root = clonePackagedFonts();
		const victim = join(root, 'roboto-400-normal.ttf');
		writeFileSync(victim, Buffer.concat([readFileSync(victim), Buffer.from([0x00])]));
		expect(() => loadPackagedFontAssets(root)).toThrow(
			'packaged_font_digest_mismatch:roboto-400-normal.ttf'
		);
	});

	it('refuses a missing packaged face by name', () => {
		const root = clonePackagedFonts();
		rmSync(join(root, 'lato-400-italic.ttf'));
		expect(() => loadPackagedFontAssets(root)).toThrow('packaged_font_invalid:lato-400-italic.ttf');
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
			const sortedFontKeys = Object.keys(fonts.fontFiles).sort();
			const boldFontToken = `FONT_${sortedFontKeys.indexOf('Inter:700')}.ttf`;
			expect(sortedFontKeys.indexOf('Inter:700')).toBeGreaterThanOrEqual(0);
			expect(ready.quality?.finishingManifest?.command.join(' ')).toContain(
				`drawtext=fontfile=${boldFontToken}`
			);
			store.close();
		},
		120_000
	);
});
