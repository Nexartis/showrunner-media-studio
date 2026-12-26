// SPDX-License-Identifier: MIT
import { spawn } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env/private', () => ({}));

import { applySqlitePragmas } from '../../src/lib/server/sqlite-pragmas';
import {
	exportStudioProfileBundle,
	importStudioProfileBundle
} from '../../src/lib/server/studio-profile-bundle';
import sharpRuntime, { resolveSharpConcurrency } from '../../src/lib/server/sharp-runtime';
import {
	resolveOnnxModelDir,
	resolveOnnxThreads
} from '../../src/lib/server/catalog-intelligence/neural-models';
import {
	resolveWhisperCapabilities,
	resolveWhisperModelDir
} from '../../src/lib/server/catalog-intelligence/deep-analyzer';
import {
	buildVaapiH264ProbeArgs,
	clearLinuxHwProbeCache,
	peekLinuxHardwareAcceleration,
	probeLinuxHardwareAccelerationAsync,
	warmLinuxHardwareAccelerationProbe
} from '../../src/lib/server/linux-hw-probe';
import { runWithVaapiLock } from '../../src/lib/server/local-sqlite/node-media';
import {
	localControlPlaneStoreOptions,
	resolvePackagedFontDir
} from '../../src/lib/server/local-sqlite/runtime-host';
import { createShowCompilerEngine } from '../../src/lib/server/show-compiler/engine';
import { GET as healthGet } from '../../src/routes/api/health/+server';
import {
	buildCollectionStandardArgs,
	buildShortEpisodicArgs
} from '../../scripts/brand-showrunner-video.mjs';
import { buildMasterVideoArgs } from '../../scripts/dj-sets-master.mts';

const tempDirs: string[] = [];
const savedEnv = { ...process.env };

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function restoreEnv(): void {
	for (const key of Object.keys(process.env)) {
		if (!(key in savedEnv)) delete process.env[key];
	}
	Object.assign(process.env, savedEnv);
}

afterEach(() => {
	restoreEnv();
	clearLinuxHwProbeCache();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('1. Shared SQLite PRAGMAs & busy-lock studio-profile-bundle handling', () => {
	it('applies WAL, NORMAL sync, foreign_keys, cache_size, temp_store, busy_timeout, and mmap_size', () => {
		const dir = makeTempDir('v131-pragmas-');
		const dbPath = join(dir, 'store.db');
		const db = new Database(dbPath);
		try {
			applySqlitePragmas(db);
			expect(db.pragma('busy_timeout', { simple: true })).toBe(8000);
			expect(db.pragma('temp_store', { simple: true })).toBe(2);
			expect(db.pragma('cache_size', { simple: true })).toBe(-16000);
			expect(String(db.pragma('journal_mode', { simple: true })).toLowerCase()).toBe('wal');
			expect(db.pragma('synchronous', { simple: true })).toBe(1);
			expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
			expect(Number(db.pragma('mmap_size', { simple: true }))).toBeGreaterThanOrEqual(0);
			db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)');
		} finally {
			db.close();
		}

		const ro = new Database(dbPath, { readonly: true });
		try {
			applySqlitePragmas(ro, { readonly: true, busyTimeoutMs: 10000, cacheSizeKb: 8000 });
			expect(ro.pragma('busy_timeout', { simple: true })).toBe(10000);
			expect(ro.pragma('temp_store', { simple: true })).toBe(2);
			expect(ro.pragma('cache_size', { simple: true })).toBe(-8000);
		} finally {
			ro.close();
		}
	});

	it(
		'waits cleanly for short SIGNAL DB locks on export/import and rethrows SQLITE_BUSY instead of swallowing it',
		async () => {
			const dir = makeTempDir('v131-bundle-lock-');
			const intake = join(dir, 'intake');
			const artifacts = join(dir, 'artifacts');
			const compilerOut = join(artifacts, 'dj-sets-drafts-v2');
			const signalDbPath = join(dir, 'signal.sqlite');
			mkdirSync(intake, { recursive: true });
			mkdirSync(compilerOut, { recursive: true });

			const initDb = new Database(signalDbPath);
			try {
				applySqlitePragmas(initDb);
				initDb.exec(
					`CREATE TABLE research_topics (id TEXT PRIMARY KEY, subject TEXT NOT NULL)`
				);
				initDb
					.prepare(`INSERT INTO research_topics (id, subject) VALUES (?, ?)`)
					.run('topic-1', 'Alpha Subject');
			} finally {
				initDb.close();
			}

			const envMap = {
				...process.env,
				MEDIA_STUDIO_DESKTOP_INTAKE_ROOT: intake,
				MEDIA_STUDIO_ARTIFACT_ROOT: artifacts,
				DJ_SETS_OUT: compilerOut,
				MEDIA_STUDIO_STORAGE_CONFIG_PATH: join(dir, 'storage-locations.json'),
				MEDIA_STUDIO_BRANDING_DB_PATH: join(dir, 'branding-reviews.db'),
				MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH: join(dir, 'showrunner-connection.json'),
				MEDIA_STUDIO_AGENT_OS_DIR: join(dir, 'agent-os'),
				MEDIA_STUDIO_SIGNAL_DB_PATH: signalDbPath
			};
			Object.assign(process.env, envMap);

			const bundle = exportStudioProfileBundle({ runtimeEnv: envMap });
			expect(bundle.payload.signal.tables.research_topics).toHaveLength(1);

			// Hold an exclusive write lock briefly in a child process; import must wait via busy_timeout and succeed
			const holder = spawn(
				process.execPath,
				[
					'-e',
					`const Database = require('better-sqlite3');
					const db = new Database(process.argv[1]);
					db.exec('BEGIN EXCLUSIVE');
					process.stdout.write('LOCKED\\n');
					setTimeout(() => { db.exec('COMMIT'); db.close(); }, 350);`,
					signalDbPath
				],
				{ stdio: ['ignore', 'pipe', 'pipe'] }
			);
			await new Promise<void>((resolveReady, rejectReady) => {
				holder.once('error', rejectReady);
				holder.stdout.once('data', () => resolveReady());
			});
			const imported = importStudioProfileBundle(bundle, {
				mode: 'merge',
				runtimeEnv: envMap
			});
			expect(imported.restored.signalRows).toBe(1);
			await new Promise<void>((resolveExit) => holder.once('close', () => resolveExit()));

			// Now hold an exclusive lock indefinitely in-process so timeout expires -> must rethrow SQLITE_BUSY
			const blockingDb = new Database(signalDbPath);
			blockingDb.exec('BEGIN EXCLUSIVE');
			try {
				expect(() =>
					importStudioProfileBundle(bundle, {
						mode: 'merge',
						runtimeEnv: envMap
					})
				).toThrow(/database is locked|SQLITE_BUSY/iu);
			} finally {
				blockingDb.exec('ROLLBACK');
				blockingDb.close();
			}
		},
		20_000
	);
});

describe('2. ARM64 sharp concurrency cap', () => {
	it('bounds default sharp concurrency to 2..4 and honors clamped MEDIA_STUDIO_SHARP_CONCURRENCY', () => {
		expect(resolveSharpConcurrency({}, 2)).toBe(2);
		expect(resolveSharpConcurrency({}, 4)).toBe(2);
		expect(resolveSharpConcurrency({}, 6)).toBe(3);
		expect(resolveSharpConcurrency({}, 10)).toBe(4);
		expect(resolveSharpConcurrency({}, 32)).toBe(4);
		expect(resolveSharpConcurrency({ MEDIA_STUDIO_SHARP_CONCURRENCY: '1' }, 10)).toBe(1);
		expect(resolveSharpConcurrency({ MEDIA_STUDIO_SHARP_CONCURRENCY: '6' }, 10)).toBe(6);
		expect(resolveSharpConcurrency({ MEDIA_STUDIO_SHARP_CONCURRENCY: '99' }, 10)).toBe(16);
		expect(resolveSharpConcurrency({ MEDIA_STUDIO_SHARP_CONCURRENCY: '0' }, 10)).toBe(4);
		expect(resolveSharpConcurrency({ MEDIA_STUDIO_SHARP_CONCURRENCY: 'abc' }, 10)).toBe(4);

		expect(sharpRuntime.concurrency()).toBe(resolveSharpConcurrency());
		expect(sharpRuntime.cache().memory.max).toBeLessThanOrEqual(64);
		expect(sharpRuntime.cache().items.max).toBeLessThanOrEqual(50);
	});
});

describe('3. ARM64 ONNX thread cap & OS-aware model directories', () => {
	it('computes bounded ONNX thread count and OS-aware ONNX/Whisper model directories', () => {
		expect(resolveOnnxThreads({}, 2)).toBe(2);
		expect(resolveOnnxThreads({}, 6)).toBe(3);
		expect(resolveOnnxThreads({}, 10)).toBe(4);
		expect(resolveOnnxThreads({ MEDIA_STUDIO_ONNX_THREADS: '3' }, 10)).toBe(3);
		expect(resolveOnnxThreads({ MEDIA_STUDIO_ONNX_THREADS: '50' }, 10)).toBe(16);

		expect(
			resolveOnnxModelDir({
				platform: 'darwin',
				homeDir: '/Users/operator',
				env: {}
			})
		).toBe('/Users/operator/Library/Application Support/Showrunner Media Studio/models/onnx');

		expect(
			resolveOnnxModelDir({
				platform: 'darwin',
				homeDir: '/Users/operator',
				env: { MEDIA_STUDIO_DATA_DIR: '/Volumes/Studio/data' }
			})
		).toBe(join(resolve('/Volumes/Studio/data'), 'models', 'onnx'));

		expect(
			resolveWhisperModelDir({
				platform: 'darwin',
				homeDir: '/Users/operator',
				env: { MEDIA_STUDIO_DATA_DIR: '/Volumes/Studio/data' }
			})
		).toBe(join(resolve('/Volumes/Studio/data'), 'models', 'whisper'));

		expect(
			resolveOnnxModelDir({
				platform: 'linux',
				homeDir: '/home/operator',
				env: {}
			})
		).toBe('/home/operator/.local/share/showrunner-mediastudio/data/models/onnx');

		expect(
			resolveOnnxModelDir({
				platform: 'linux',
				homeDir: '/home/operator',
				env: { XDG_DATA_HOME: '/srv/xdg-data' }
			})
		).toBe('/srv/xdg-data/showrunner-mediastudio/data/models/onnx');

		expect(
			resolveOnnxModelDir({
				platform: 'linux',
				homeDir: '/home/operator',
				env: { MEDIA_STUDIO_DATA_DIR: '/var/lib/showrunner' }
			})
		).toBe('/var/lib/showrunner/models/onnx');

		expect(
			resolveOnnxModelDir({
				platform: 'win32',
				homeDir: '/Users/operator',
				env: { LOCALAPPDATA: '/win/AppData/Local' }
			})
		).toBe('/win/AppData/Local/Showrunner Media Studio/data/models/onnx');

		expect(
			resolveOnnxModelDir({
				platform: 'linux',
				homeDir: '/home/operator',
				env: { MEDIA_STUDIO_ONNX_MODEL_DIR: '/opt/custom-onnx' }
			})
		).toBe(resolve('/opt/custom-onnx'));

		expect(
			resolveWhisperModelDir({
				platform: 'linux',
				homeDir: '/home/operator',
				env: { MEDIA_STUDIO_DATA_DIR: '/var/lib/showrunner' }
			})
		).toBe('/var/lib/showrunner/models/whisper');

		const dir = makeTempDir('v131-whisper-');
		const modelDir = join(dir, 'models', 'whisper');
		mkdirSync(modelDir, { recursive: true });
		const fakeBin = join(dir, 'whisper-cli');
		const fakeModel = join(modelDir, 'ggml-small.bin');
		writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
		writeFileSync(fakeModel, 'bin');

		const caps = resolveWhisperCapabilities({
			platform: 'linux',
			homeDir: '/home/operator',
			env: {
				MEDIA_STUDIO_DATA_DIR: dir,
				MEDIA_STUDIO_WHISPER_PATH: fakeBin
			}
		});
		expect(caps.whisperBin).toBe(fakeBin);
		expect(caps.modelPath).toBe(fakeModel);
		expect(caps.modelName).toBe('whisper-small');
	});

	it('passes session_options intraOpNumThreads & interOpNumThreads=1 to @huggingface/transformers loaders', async () => {
		const dir = makeTempDir('v131-onnx-opts-');
		const pipelineCalls: Array<Record<string, unknown>> = [];
		const autoModelCalls: Array<Record<string, unknown>> = [];
		const rerankModelCalls: Array<Record<string, unknown>> = [];

		vi.resetModules();
		vi.doMock('@huggingface/transformers', () => ({
			env: { cacheDir: '', localModelPath: '', allowLocalModels: true, allowRemoteModels: false },
			pipeline: vi.fn(async (_task: string, _model: string, opts: Record<string, unknown>) => {
				pipelineCalls.push(opts);
				return async () => ({ data: new Float32Array([1, 0, 0, 0]) });
			}),
			AutoProcessor: {
				from_pretrained: vi.fn(async () => async () => ({ pixel_values: [1] }))
			},
			AutoTokenizer: {
				from_pretrained: vi.fn(async () => () => ({ input_ids: [1] }))
			},
			AutoModel: {
				from_pretrained: vi.fn(async (_id: string, opts: Record<string, unknown>) => {
					autoModelCalls.push(opts);
					return async () => ({ text_embeds: { data: new Float32Array([1, 0]) } });
				})
			},
			AutoModelForSequenceClassification: {
				from_pretrained: vi.fn(async (_id: string, opts: Record<string, unknown>) => {
					rerankModelCalls.push(opts);
					return async () => ({ logits: { data: new Float32Array([0.5]) } });
				})
			},
			RawImage: class {
				static async read() {
					return {};
				}
			}
		}));

		process.env.MEDIA_STUDIO_ONNX_THREADS = '3';
		process.env.MEDIA_STUDIO_ENABLE_ONNX_IN_TESTS = '1';
		try {
			const visionMod = await import('../../src/lib/server/analysis/local-vision');
			const neuralMod = await import('../../src/lib/server/catalog-intelligence/neural-models');

			const scorer = visionMod.createLocalVisionScorer({ modelDir: dir, allowDownload: false });
			await scorer(['frame-1.jpg']).catch(() => undefined);

			await neuralMod.embedTextLocal('neon synthwave', 'query', { modelDir: dir, allowDownload: true });
			await neuralMod.embedVisualQueryLocal('cyberpunk city', { modelDir: dir, allowDownload: true });
			await neuralMod.rerankPairsLocal('cyberpunk', ['neon city'], { modelDir: dir, allowDownload: true });

			expect(pipelineCalls.length).toBeGreaterThanOrEqual(2);
			for (const opts of pipelineCalls) {
				expect(opts.session_options).toEqual({ intraOpNumThreads: 3, interOpNumThreads: 1 });
			}
			expect(autoModelCalls[0]?.session_options).toEqual({
				intraOpNumThreads: 3,
				interOpNumThreads: 1
			});
			expect(rerankModelCalls[0]?.session_options).toEqual({
				intraOpNumThreads: 3,
				interOpNumThreads: 1
			});
		} finally {
			vi.doUnmock('@huggingface/transformers');
			vi.resetModules();
		}
	});
});

describe('4. Async non-blocking /api/health & Linux HW probe hardening', () => {
	it('includes -bf 0 in VA-API probe args and deduplicates in-flight async probes', async () => {
		const args = buildVaapiH264ProbeArgs('/dev/dri/renderD128');
		const codecIdx = args.indexOf('h264_vaapi');
		expect(codecIdx).toBeGreaterThan(0);
		expect(args.slice(codecIdx, codecIdx + 3)).toEqual(['h264_vaapi', '-bf', '0']);

		const dir = makeTempDir('v131-hw-dedup-');
		const dev = join(dir, 'renderD128');
		const counterFile = join(dir, 'count.txt');
		const fakeFfmpeg = join(dir, 'ffmpeg-count.sh');
		writeFileSync(dev, '', { mode: 0o600 });
		writeFileSync(
			fakeFfmpeg,
			`#!/bin/sh\necho x >> "${counterFile}"\nsleep 0.15\nexit 0\n`,
			{ mode: 0o755 }
		);

		clearLinuxHwProbeCache();
		const [a, b, c] = await Promise.all([
			probeLinuxHardwareAccelerationAsync({
				ffmpegPath: fakeFfmpeg,
				encodersOutput: ' V..... h264_vaapi',
				vaapiDevice: dev,
				nvidiaDevice: join(dir, 'missing-nv')
			}),
			probeLinuxHardwareAccelerationAsync({
				ffmpegPath: fakeFfmpeg,
				encodersOutput: ' V..... h264_vaapi',
				vaapiDevice: dev,
				nvidiaDevice: join(dir, 'missing-nv')
			}),
			probeLinuxHardwareAccelerationAsync({
				ffmpegPath: fakeFfmpeg,
				encodersOutput: ' V..... h264_vaapi',
				vaapiDevice: dev,
				nvidiaDevice: join(dir, 'missing-nv')
			})
		]);
		expect([a, b, c]).toEqual(['vaapi', 'vaapi', 'vaapi']);
		expect(readFileSync(counterFile, 'utf8').trim().split('\n')).toHaveLength(1);
		expect(
			peekLinuxHardwareAcceleration({
				ffmpegPath: fakeFfmpeg,
				vaapiDevice: dev,
				nvidiaDevice: join(dir, 'missing-nv')
			})
		).toBe('vaapi');
	});

	it('serves GET /api/health in <100ms while warming with zero spawnSync in route source', async () => {
		const healthSrc = readFileSync(
			resolve(process.cwd(), 'src/routes/api/health/+server.ts'),
			'utf8'
		);
		expect(healthSrc).not.toContain('spawnSync');

		const dir = makeTempDir('v131-health-warm-');
		const dev = join(dir, 'renderD128');
		const slowFfmpeg = join(dir, 'ffmpeg-slow.sh');
		writeFileSync(dev, '', { mode: 0o600 });
		writeFileSync(
			slowFfmpeg,
			`#!/bin/sh
if [ "$2" = "-encoders" ]; then
  sleep 1.0
  echo " V..... h264_vaapi"
  exit 0
fi
if [ "$2" = "-filters" ]; then
  sleep 1.0
  echo " T.. drawtext"
  exit 0
fi
sleep 0.2
exit 0
`,
			{ mode: 0o755 }
		);

		process.env.MEDIA_STUDIO_FFMPEG_PATH = slowFfmpeg;
		process.env.MEDIA_STUDIO_VAAPI_DEVICE = dev;
		clearLinuxHwProbeCache();

		// Kick off background warm just like hooks.server.ts bootstrapRuntime()
		const warmPromise = warmLinuxHardwareAccelerationProbe({
			ffmpegPath: slowFfmpeg,
			vaapiDevice: dev
		});

		const started = performance.now();
		const res = await healthGet({
			locals: { requestId: 'req-warm-1' },
			request: new Request('http://127.0.0.1:5191/api/health'),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } }
		} as never);
		const elapsedMs = performance.now() - started;

		expect(res.status).toBe(200);
		if (process.platform === 'linux') {
			// Linux warm-up already in flight -> returns immediately without waiting for cold budget
			expect(elapsedMs).toBeLessThan(100);
		} else {
			// Non-Linux cold boot -> bounded by 250ms budget instead of blocking for the 1000ms probe
			expect(elapsedMs).toBeLessThan(600);
		}

		// Subsequent request while probe is in flight returns immediately on every OS
		const started2 = performance.now();
		const res2 = await healthGet({
			locals: { requestId: 'req-warm-2' },
			request: new Request('http://127.0.0.1:5191/api/health'),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } }
		} as never);
		const elapsed2Ms = performance.now() - started2;
		expect(res2.status).toBe(200);
		expect(elapsed2Ms).toBeLessThan(100);

		const body = (await res.json()) as {
			data: { capabilities: { hardwareAcceleration: string } };
		};
		if (process.platform === 'linux') {
			expect(body.data.capabilities.hardwareAcceleration).toBe('unknown');
		}

		await warmPromise;
	});

	it('expires /api/health probe cache after NEGATIVE_PROBE_TTL_MS when -filters fails transiently while -encoders succeeds', async () => {
		const dir = makeTempDir('v131-health-filters-ttl-');
		const dev = join(dir, 'renderD128');
		const marker = join(dir, 'filters-failed-once');
		const flakyFfmpeg = join(dir, 'ffmpeg-flaky-filters.sh');
		writeFileSync(dev, '', { mode: 0o600 });
		writeFileSync(
			flakyFfmpeg,
			`#!/bin/sh
if [ "$2" = "-encoders" ]; then
  printf ' V..... libx264\\n V..... h264_videotoolbox\\n'
  exit 0
fi
if [ "$2" = "-filters" ]; then
  if [ ! -f "${marker}" ]; then
    : > "${marker}"
    exit 1
  fi
  echo " T.. drawtext"
  exit 0
fi
exit 0
`,
			{ mode: 0o755 }
		);

		process.env.MEDIA_STUDIO_FFMPEG_PATH = flakyFfmpeg;
		process.env.MEDIA_STUDIO_VAAPI_DEVICE = dev;
		clearLinuxHwProbeCache();

		const waitForSettledHealth = async (reqId: string) => {
			for (let attempt = 0; attempt < 40; attempt += 1) {
				const res = await healthGet({
					locals: { requestId: `${reqId}-${attempt}` },
					request: new Request('http://127.0.0.1:5191/api/health'),
					platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } }
				} as never);
				expect(res.status).toBe(200);
				const body = (await res.json()) as {
					data: { capabilities: { hardwareAcceleration: string; ffmpegDrawtext?: boolean } };
				};
				if (body.data.capabilities.hardwareAcceleration !== 'unknown') {
					return body.data.capabilities;
				}
				await new Promise((r) => setTimeout(r, 25));
			}
			throw new Error(`health probe did not settle for ${reqId}`);
		};

		const realNow = Date.now;
		let fakeNow = realNow();
		Date.now = () => fakeNow;
		try {
			const caps1 = await waitForSettledHealth('req-flaky-1');
			expect(caps1.ffmpegDrawtext).toBe(false);

			// Still within 30s negative TTL -> stays cached at false
			fakeNow += 5_000;
			const capsCached = await waitForSettledHealth('req-flaky-cached');
			expect(capsCached.ffmpegDrawtext).toBe(false);

			// Advance past 30s negative probe TTL and verify re-probe recovers drawtext=true
			fakeNow += 31_000;
			const caps2 = await waitForSettledHealth('req-flaky-2');
			expect(caps2.ffmpegDrawtext).toBe(true);
		} finally {
			Date.now = realNow;
		}
	});
});

describe('5. FFmpeg -bf 0, -filter_complex_threads placement & VA-API lockfile PID liveness', () => {
	it('places -filter_complex_threads before first -i and passes -bf 0 for h264_vaapi', () => {
		process.env.MEDIA_STUDIO_FFMPEG_THREADS = '4';
		const std = buildCollectionStandardArgs({
			source: '/tmp/in.mp4',
			outputFile: '/tmp/out.mp4',
			durationSeconds: 30,
			logoPath: null,
			fontPath: '/tmp/font.ttf',
			encoder: 'linux-vaapi-h264',
			attribution: { title: 'Test', creator: 'Artist', handles: 'X: @artist' }
		});
		const stdFilterThreadsIdx = std.args.indexOf('-filter_complex_threads');
		const stdFirstInputIdx = std.args.indexOf('-i');
		expect(stdFilterThreadsIdx).toBeGreaterThan(-1);
		expect(stdFilterThreadsIdx).toBeLessThan(stdFirstInputIdx);
		expect(std.args[stdFilterThreadsIdx + 1]).toBe('4');
		const stdVaapiIdx = std.args.indexOf('h264_vaapi');
		expect(std.args.slice(stdVaapiIdx, stdVaapiIdx + 3)).toEqual(['h264_vaapi', '-bf', '0']);

		const shortArgs = buildShortEpisodicArgs({
			source: '/tmp/in.mp4',
			outputFile: '/tmp/out.mp4',
			durationSeconds: 30,
			logoPath: null,
			fontPath: '/tmp/font.ttf',
			encoder: 'linux-vaapi-h264',
			attribution: { title: 'Short', creator: 'Director', handles: 'X: @director' }
		});
		const shortFilterThreadsIdx = shortArgs.args.indexOf('-filter_complex_threads');
		const shortFirstInputIdx = shortArgs.args.indexOf('-i');
		expect(shortFilterThreadsIdx).toBeGreaterThan(-1);
		expect(shortFilterThreadsIdx).toBeLessThan(shortFirstInputIdx);
		const shortVaapiIdx = shortArgs.args.indexOf('h264_vaapi');
		expect(shortArgs.args.slice(shortVaapiIdx, shortVaapiIdx + 3)).toEqual([
			'h264_vaapi',
			'-bf',
			'0'
		]);

		const master = buildMasterVideoArgs('reencode', 'h264_vaapi');
		const masterVaapiIdx = master.videoArgs.indexOf('h264_vaapi');
		expect(master.videoArgs.slice(masterVaapiIdx, masterVaapiIdx + 3)).toEqual([
			'h264_vaapi',
			'-bf',
			'0'
		]);

		const renderStateSrc = readFileSync(
			resolve(process.cwd(), 'scripts/dj-sets-render-state.mts'),
			'utf8'
		);
		expect(renderStateSrc).toMatch(
			/\.\.\.enc\.preInputArgs,\s*\.\.\.FFMPEG_FILTER_THREAD_ARGS,\s*\.\.\.input,/u
		);
		expect(renderStateSrc).toMatch(
			/\.\.\.enc\.preInputArgs,\s*\.\.\.FFMPEG_FILTER_THREAD_ARGS,\s*\.\.\.inputArgs,/u
		);
		expect(renderStateSrc).toMatch(
			/'-c:v',\s*'h264_vaapi',\s*'-bf',\s*'0',/u
		);
	});

	it('retains stale-mtime VA-API lock held by a live PID and evicts dead/unparseable PID locks', async () => {
		const dir = makeTempDir('v131-vaapi-pid-');
		const lockPath = join(dir, 'vaapi.lock');
		const oldTime = new Date(Date.now() - 120_000);

		// 1. Live PID with >30s mtime MUST NOT be evicted
		writeFileSync(lockPath, `${process.pid}\n`, { mode: 0o600 });
		utimesSync(lockPath, oldTime, oldTime);
		await expect(
			runWithVaapiLock(120, async () => 'acquired', {
				lockPath,
				staleMs: 30_000,
				pollMs: 20,
				minWaitMs: 120
			})
		).rejects.toThrow('vaapi_encode_lock_timeout');
		expect(existsSync(lockPath)).toBe(true);
		expect(readFileSync(lockPath, 'utf8').trim()).toBe(String(process.pid));

		// 2. Dead PID (ESRCH) with >30s mtime MUST be evicted and re-acquired with current PID
		writeFileSync(lockPath, '99999999\n', { mode: 0o600 });
		utimesSync(lockPath, oldTime, oldTime);
		let pidInsideLock = '';
		const resDead = await runWithVaapiLock(
			200,
			async () => {
				pidInsideLock = readFileSync(lockPath, 'utf8').trim();
				return 'ok-dead';
			},
			{ lockPath, staleMs: 30_000, pollMs: 20, minWaitMs: 200 }
		);
		expect(resDead).toBe('ok-dead');
		expect(pidInsideLock).toBe(String(process.pid));
		expect(existsSync(lockPath)).toBe(false);

		// 3. Unparseable/empty lockfile with >30s mtime MUST be evicted safely
		writeFileSync(lockPath, 'corrupt-pid\n', { mode: 0o600 });
		utimesSync(lockPath, oldTime, oldTime);
		const resCorrupt = await runWithVaapiLock(200, async () => 'ok-corrupt', {
			lockPath,
			staleMs: 30_000,
			pollMs: 20,
			minWaitMs: 200
		});
		expect(resCorrupt).toBe('ok-corrupt');
	});
});

describe('6. runtime-host.ts build/client/fonts fallback parity', () => {
	it('resolves packaged font directory across env, runtimeRoot/build/client/fonts, cwd/build/client/fonts, and static/fonts', () => {
		const root = makeTempDir('v131-fonts-');
		const runtimeRoot = join(root, 'runtime');
		const cwdDir = join(root, 'cwd');
		const runtimeBuiltFonts = join(runtimeRoot, 'build', 'client', 'fonts');
		const cwdBuiltFonts = join(cwdDir, 'build', 'client', 'fonts');
		mkdirSync(runtimeBuiltFonts, { recursive: true });
		mkdirSync(cwdBuiltFonts, { recursive: true });

		// Copy real packaged fonts into runtimeBuiltFonts so loadPackagedFontAssets succeeds too
		const repoFontsDir = resolve(process.cwd(), 'static', 'fonts');
		for (const name of readdirSync(repoFontsDir)) {
			if (!name.endsWith('.ttf')) continue;
			const src = join(repoFontsDir, name);
			writeFileSync(join(runtimeBuiltFonts, name), readFileSync(src));
			writeFileSync(join(cwdBuiltFonts, name), readFileSync(src));
		}

		expect(
			resolvePackagedFontDir({ MEDIA_STUDIO_RUNTIME_ROOT: runtimeRoot }, cwdDir)
		).toBe(runtimeBuiltFonts);

		expect(resolvePackagedFontDir({}, cwdDir)).toBe(cwdBuiltFonts);

		const customFonts = join(root, 'custom-fonts');
		mkdirSync(customFonts, { recursive: true });
		expect(
			resolvePackagedFontDir(
				{ MEDIA_STUDIO_FONT_DIR: customFonts, MEDIA_STUDIO_RUNTIME_ROOT: runtimeRoot },
				cwdDir
			)
		).toBe(customFonts);

		const opts = localControlPlaneStoreOptions({ MEDIA_STUDIO_RUNTIME_ROOT: runtimeRoot }, cwdDir);
		expect(opts.captionsFontFile).toContain(join('build', 'client', 'fonts'));
	});
});

describe('7. Show Compiler /sync-local mutateCatalog stale-cache preservation', () => {
	it('preserves concurrent disk catalog updates written after jsonCache was primed', async () => {
		const root = makeTempDir('v131-sync-local-');
		const outDir = join(root, 'out');
		const intakeDir = join(root, 'intake');
		mkdirSync(outDir, { recursive: true });
		mkdirSync(intakeDir, { recursive: true });

		process.env.MEDIA_STUDIO_INCOMING_ROOT = intakeDir;
		process.env.MEDIA_STUDIO_ARTIFACT_ROOT = root;

		const catalogPath = join(outDir, 'catalog-v2.json');
		writeFileSync(
			catalogPath,
			JSON.stringify({
				schema: 'aimvs-dj-sets-catalog/v2',
				items: [
					{
						id: 'cloud-item-a',
						title: 'Item A',
						name: 'Item A',
						kind: 'clip',
						durationSeconds: 180
					}
				]
			})
		);
		writeFileSync(
			join(outDir, 'state-v2.json'),
			JSON.stringify({ schema: 'aimvs-dj-sets-state/v2', revision: 1, comps: [] })
		);

		const engine = createShowCompilerEngine({ out: outDir, repoRoot: process.cwd() });
		// Prime jsonCache by reading catalog through engine
		const firstRead = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/catalog'),
			'/catalog'
		);
		expect(firstRead.status).toBe(200);

		// External writer appends a new item directly to catalog-v2.json (engine jsonCache still has 1 item)
		writeFileSync(
			catalogPath,
			JSON.stringify({
				schema: 'aimvs-dj-sets-catalog/v2',
				items: [
					{
						id: 'cloud-item-a',
						title: 'Item A',
						name: 'Item A',
						kind: 'clip',
						durationSeconds: 180
					},
					{
						id: 'cloud-item-b',
						title: 'Item B',
						name: 'Item B',
						kind: 'clip',
						durationSeconds: 210
					}
				]
			})
		);

		const syncRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/sync-local', { method: 'POST' }),
			'/sync-local'
		);
		expect(syncRes.status).toBe(200);

		const after = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
			items: Array<{ id: string }>;
		};
		expect(after.items.map((i) => i.id).sort()).toEqual(['cloud-item-a', 'cloud-item-b']);
	});
});

describe('8. deploy-dev.mjs fail-closed extra argument validation', () => {
	it('rejects --containers-rollout=none on non-quality targets and unknown flags on quality', async () => {
		const runDeployDev = (args: string[]) =>
			new Promise<{ status: number | null; stderr: string }>((resolveResult, rejectResult) => {
				const child = spawn(process.execPath, [resolve(process.cwd(), 'scripts/deploy-dev.mjs'), ...args], {
					cwd: process.cwd(),
					stdio: ['ignore', 'ignore', 'pipe']
				});
				let stderr = '';
				child.stderr.on('data', (chunk) => {
					stderr += String(chunk);
				});
				child.once('error', rejectResult);
				child.once('close', (status) => resolveResult({ status, stderr }));
			});

		for (const badArgs of [
			['web', '--containers-rollout=none'],
			['quality', '--containers-rollout=immediate'],
			['quality', '--containers-rollout', 'immediate'],
			['quality', '--containers-rollout=none', '--extra']
		]) {
			const res = await runDeployDev(badArgs);
			expect(res.status, badArgs.join(' ')).not.toBe(0);
			expect(res.stderr, badArgs.join(' ')).toContain('unexpected_dev_deploy_argument');
		}
	});
});
