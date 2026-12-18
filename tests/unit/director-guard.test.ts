// SPDX-License-Identifier: MIT
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
	directorManaged,
	isPreviewOnly,
	protectedDigests
} from '../../src/lib/server/director-guard';
import { clearBrandingProbeCache, scanIncomingVideos } from '../../src/lib/server/branding-inventory';

const plain = { sourceSha256: 'a'.repeat(64), filePath: 'musicvideoshow.ai/clip.mp4' };
let dir: string | undefined;
afterEach(() => {
	vi.unstubAllEnvs();
	if (dir) rmSync(dir, { force: true, recursive: true });
	dir = undefined;
});
function link() {
	dir = mkdtempSync(join(tmpdir(), 'studio-private-check-'));
	vi.stubEnv('MEDIA_STUDIO_DB_PATH', join(dir, 'control-plane.db'));
	vi.stubEnv('MEDIA_STUDIO_DESKTOP_RUNTIME', '1');
	vi.stubEnv('MEDIA_STUDIO_BRANDING_HASH_CACHE', join(dir, 'hashes.json'));
	vi.stubEnv('MEDIA_STUDIO_BRANDING_DB_PATH', join(dir, 'labels.db'));
	writeFileSync(
		join(dir, 'director-intake.json'),
		JSON.stringify({ enabled: false, brandAimv: false })
	);
	return dir;
}
it('keeps protections while paused and honors a second source with the same file', () => {
	const root = link();
	expect(directorManaged()).toBe(true);
	expect(isPreviewOnly(plain, protectedDigests())).toBe(false);
	writeFileSync(join(root, 'director-preview-only.json'), JSON.stringify([plain.sourceSha256]));
	expect(isPreviewOnly(plain, protectedDigests())).toBe(true);
	vi.stubEnv('MEDIA_STUDIO_DESKTOP_RUNTIME', '0');
	expect(isPreviewOnly({ ...plain, keywords: ['ocme'] }, protectedDigests())).toBe(false);
});
it('fails closed on an unreadable list of protected uploads', () => {
	const root = link();
	writeFileSync(join(root, 'director-preview-only.json'), '["not-a-digest"]');
	expect(protectedDigests).toThrow(/preview list/u);
});
it.each([
	{ sourceType: 'ocmeco' },
	{ filePath: '/intake/ocmeco.org/day/sample.mp4' },
	{ showrunnerBaseUrl: 'https://ocmeco.org' },
	{ title: 'Song #OCME' },
	{ description: 'Other #OcMe' },
	{ keywords: ['AIMV', 'ocme'] },
	{ registryContentStatus: 'pending_deletion' }
])('excludes restricted metadata %o', (meta) => {
	expect(isPreviewOnly({ ...plain, ...meta }, new Set())).toBe(true);
});
it('excludes both copies if only one sidecar carries the OCME tag', () => {
	const root = link();
	writeFileSync(join(root, 'first.mp4'), '');
	writeFileSync(join(root, 'second.mp4'), '');
	writeFileSync(join(root, 'second.mp4.meta.json'), JSON.stringify({ keywords: ['OCME'] }));
	const scan = scanIncomingVideos(root);
	expect(scan.excluded.previewOnly).toBe(1);
	expect(scan.excludedStems.sort()).toEqual(['first', 'second']);
	expect(scan.items).toHaveLength(0);
});
it('separates audio-only masters while keeping silent bumpers and probe errors visible', () => {
	const root = link();
	const script = join(root, 'probe');
	writeFileSync(
		script,
		'#!/bin/sh\ncase "$*" in\n *audio.mp4*) echo \'{"streams":[{"codec_type":"audio","codec_name":"pcm_s16le"}]}\';;\n *) echo \'{"streams":[{"codec_type":"video","codec_name":"h264","width":1280,"height":720}]}\';;\nesac\n',
		{ mode: 0o700 }
	);
	vi.stubEnv('MEDIA_STUDIO_FFPROBE_PATH', script);
	writeFileSync(join(root, 'audio.mp4'), 'audio');
	writeFileSync(join(root, 'silent.mp4'), 'video');
	writeFileSync(join(root, 'missing.mp4'), '');
	const scan = scanIncomingVideos(root);
	expect(scan.excluded.audioOnly).toBe(1);
	expect(scan.excludedStems).toEqual(['audio']);
	expect(scan.items.map((i) => i.fileName).sort()).toEqual(['missing.mp4', 'silent.mp4']);
	expect(scan.items.find((i) => i.fileName === 'silent.mp4')?.sourceSha256).toBe(
		createHash('sha256').update('video').digest('hex')
	);
});

it('reuses validated video metadata after restart but reads new tags and changed files', () => {
	const root = link();
	const script = join(root, 'probe');
	const calls = join(root, 'calls');
	const clip = join(root, 'clip.mp4');
	writeFileSync(
		script,
		`#!/bin/sh
echo probe >> "${calls}"
echo '{"format":{"duration":"24"},"streams":[{"codec_type":"video","codec_name":"h264","width":1280,"height":720}]}'
`,
		{ mode: 0o700 }
	);
	vi.stubEnv('MEDIA_STUDIO_FFPROBE_PATH', script);
	writeFileSync(clip, 'clip');
	expect(scanIncomingVideos(root).items[0]?.durationSeconds).toBe(24);
	clearBrandingProbeCache();
	expect(scanIncomingVideos(root).items[0]?.codec).toBe('h264');
	writeFileSync(clip + '.meta.json', JSON.stringify({ keywords: ['OCME'] }));
	expect(scanIncomingVideos(root).items).toHaveLength(0);
	expect(readFileSync(calls, 'utf8')).toBe('probe\n');
	writeFileSync(clip, 'changed clip');
	writeFileSync(clip + '.meta.json', '{}');
	expect(scanIncomingVideos(root).items).toHaveLength(1);
	expect(readFileSync(calls, 'utf8')).toBe('probe\nprobe\n');
});
