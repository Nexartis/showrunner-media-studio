// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { audioEncoderArgs, buildAudioBus } from '../../mcp/filter-graph.ts';
import {
	audioOutputArgs,
	canonicalJson,
	createClassifiedErrorFactory,
	deterministicThreadArgs,
	faststartOutputArgs,
	filterPath,
	isInside,
	runFfmpeg,
	safeInputPath,
	sha256File,
	videoEncoderArgs
} from '../../mcp/render-core.ts';

class TestRenderError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly retryable = false
	) {
		super(message);
		this.name = 'TestRenderError';
	}
}

const makeError = createClassifiedErrorFactory(TestRenderError);

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
	const root = mkdtempSync(join(tmpdir(), 'render-core-'));
	roots.push(root);
	return root;
}

describe('render-core', () => {
	it('canonicalJson sorts keys and omits undefined children', () => {
		expect(canonicalJson({ b: 1, a: [2, { d: 3, c: undefined }] })).toBe('{"a":[2,{"d":3}],"b":1}');
	});

	it('filterPath escapes backslash, quote, colon and comma', () => {
		expect(filterPath("a\\b'c:d,e")).toBe("a\\\\b\\'c\\:d\\,e");
	});

	it('isInside accepts the root itself and descendants only', () => {
		expect(isInside('/a/b', '/a/b')).toBe(true);
		expect(isInside('/a/b', '/a/b/c.mp4')).toBe(true);
		expect(isInside('/a/b', '/a/c.mp4')).toBe(false);
	});

	it('sha256File hashes file bytes', async () => {
		const root = tempRoot();
		const file = join(root, 'bytes.bin');
		writeFileSync(file, 'render-core');
		expect(await sha256File(file)).toBe(createHash('sha256').update('render-core').digest('hex'));
	});

	it('createClassifiedErrorFactory prefixes codes and carries retryability', () => {
		const prefixed = createClassifiedErrorFactory(TestRenderError, 'compilation');
		const error = prefixed('render_failed', 'boom', true);
		expect(error).toBeInstanceOf(TestRenderError);
		expect(error).toMatchObject({
			code: 'compilation_render_failed',
			message: 'boom',
			retryable: true
		});
		expect((makeError('plain_code', 'ok') as TestRenderError).code).toBe('plain_code');
	});

	function capture(run: () => string): unknown {
		try {
			run();
		} catch (error) {
			return error;
		}
		throw new Error('expected_refusal');
	}

	it('refuses a symlink even when its target lives inside a source root', () => {
		const root = tempRoot();
		const inbox = join(root, 'inbox');
		mkdirSync(inbox);
		const target = join(inbox, 'real.mp4');
		writeFileSync(target, 'x');
		const link = join(inbox, 'link.mp4');
		symlinkSync(target, link);
		const error = capture(() =>
			safeInputPath(link, [realpathSync(inbox)], makeError, {
				missing: 'source_missing',
				outside: 'source_outside_root'
			})
		);
		expect(error).toMatchObject({
			code: 'source_missing',
			message: `Source is not a file: ${link}`
		});
	});

	it('refuses a real file outside every configured root', () => {
		const root = tempRoot();
		const inbox = join(root, 'inbox');
		const outside = join(root, 'outside');
		mkdirSync(inbox);
		mkdirSync(outside);
		const file = join(outside, 'clip.mp4');
		writeFileSync(file, 'x');
		const error = capture(() =>
			safeInputPath(file, [realpathSync(inbox)], makeError, {
				missing: 'source_missing',
				outside: 'source_outside_root'
			})
		);
		expect(error).toMatchObject({ code: 'source_outside_root' });
	});

	it('classifies a killed ffmpeg run as a timeout', async () => {
		await expect(
			runFfmpeg(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'], 120, {
				makeError,
				rendererName: 'Test renderer',
				startCode: 'renderer_unavailable',
				failureCode: 'render_failed',
				timeoutCode: 'render_timed_out'
			})
		).rejects.toMatchObject({
			code: 'render_timed_out',
			retryable: true
		});
	});

	it('maps encoder selections to deterministic codec args', () => {
		expect(videoEncoderArgs('software-h264')).toEqual([
			'-c:v',
			'libx264',
			'-preset',
			'medium',
			'-crf',
			'18'
		]);
		expect(videoEncoderArgs(undefined)).toEqual(videoEncoderArgs('software-h264'));
		expect(videoEncoderArgs('mac-hardware-h264', 'darwin')).toEqual([
			'-c:v',
			'h264_videotoolbox',
			'-b:v',
			'14M'
		]);
		expect(videoEncoderArgs('mac-hardware-h264', 'linux')).toEqual(
			videoEncoderArgs('software-h264')
		);
		expect(videoEncoderArgs('prores', 'darwin')).toEqual([
			'-c:v',
			'prores_videotoolbox',
			'-profile:v',
			'3'
		]);
		expect(videoEncoderArgs('prores', 'linux')).toEqual(['-c:v', 'prores_aw', '-profile:v', '3']);
	});

	it('emits 48 kHz output args, faststart and deterministic threading', () => {
		expect(audioOutputArgs()).toEqual(['-ar', '48000']);
		expect(faststartOutputArgs()).toEqual(['-movflags', '+faststart']);
		expect(deterministicThreadArgs()).toEqual(['-threads', '1']);
	});
});

describe('filter-graph audio bus', () => {
	it('builds one resampled trim for a single source', () => {
		const bus = buildAudioBus({
			sources: [{ inputIndex: 3, durationSeconds: 2.5 }],
			joinMode: 'concat'
		});
		expect(bus.outLabel).toBe('bus_src_0');
		expect(bus.filters).toEqual([
			'[3:a]atrim=duration=2.5,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[bus_src_0]'
		]);
	});

	it('concatenates two sources', () => {
		const bus = buildAudioBus({
			sources: [
				{ inputIndex: 0, durationSeconds: 1 },
				{ inputIndex: 1, durationSeconds: 2 }
			],
			joinMode: 'concat'
		});
		expect(bus.outLabel).toBe('bus_join');
		expect(bus.filters).toContain('[bus_src_0][bus_src_1]concat=n=2:v=0:a=1[bus_join]');
		expect(bus.filters.join(';')).not.toContain('acrossfade');
	});

	it('chains two sources with a deterministic acrossfade', () => {
		const bus = buildAudioBus({
			sources: [
				{ inputIndex: 0, durationSeconds: 1 },
				{ inputIndex: 1, durationSeconds: 2 }
			],
			joinMode: 'acrossfade',
			crossfadeSeconds: 0.5
		});
		expect(bus.outLabel).toBe('bus_cf_1');
		expect(bus.filters).toContain('[bus_src_0][bus_src_1]acrossfade=d=0.5:c1=tri:c2=tri[bus_cf_1]');
		expect(bus.filters.join(';')).not.toContain('concat=');
	});

	it('maps the broadcast target to -23 LUFS regardless of the streaming value', () => {
		const bus = buildAudioBus({
			sources: [{ inputIndex: 0, durationSeconds: 1 }],
			joinMode: 'concat',
			loudnessTargetLufs: -14,
			targetStandard: 'broadcast-tv'
		});
		expect(bus.outLabel).toBe('bus_loud');
		expect(bus.filters.join(';')).toContain('loudnorm=I=-23:TP=-2:LRA=7');
	});

	it('resamples immediately after loudnorm exactly once', () => {
		const bus = buildAudioBus({
			sources: [{ inputIndex: 0, durationSeconds: 1 }],
			joinMode: 'concat',
			loudnessTargetLufs: -14
		});
		const graph = bus.filters.join(';');
		expect(bus.outLabel).toBe('bus_loud');
		expect(graph).toMatch(
			/loudnorm=I=-14:TP=-2:LRA=7,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo\[bus_loud\]/
		);
		expect(graph.match(/aresample=48000/g)).toHaveLength(2);
	});

	it('omits the loudness stage when no target is supplied', () => {
		const bus = buildAudioBus({
			sources: [{ inputIndex: 0, durationSeconds: 1 }],
			joinMode: 'concat'
		});
		expect(bus.filters.join(';')).not.toContain('loudnorm');
		expect(bus.outLabel).toBe('bus_src_0');
	});

	it('emits the 48 kHz encoder arg', () => {
		expect(audioEncoderArgs()).toEqual(['-ar', '48000']);
	});
});
