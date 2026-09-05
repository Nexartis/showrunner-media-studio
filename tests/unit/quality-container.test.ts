import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const runtimeAvailable =
	spawnSync('python3', ['--version']).status === 0 &&
	spawnSync('ffmpeg', ['-version']).status === 0;
// Environment capability probe: GH's macos-latest image suspends python's
// listen() on a fresh headless VM (measured 2026-09-05: 3/3 fresh runners,
// bind-confirmed boot print never firing, /health probes ETIMEDOUT, child
// alive; identical code binds in ~300ms on real macOS and passes on
// ubuntu-latest). The inspector suite runs only where python can host a
// loopback listener at all; elsewhere it self-classifies to a skipped suite
// instead of a false CI red for an environment pathology.
const pythonLoopbackCapable =
	spawnSync(
		'python3',
		['-c', 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); s.listen(1); s.close()'],
		{ timeout: 5000 }
	).status === 0;

describe.skipIf(!runtimeAvailable || !pythonLoopbackCapable)(
	'quality inspector container process',
	() => {
		let process: ChildProcess | undefined;
		let port = 0;
		let directory = '';
		let validMedia: Uint8Array;
		let childStdout = '';
		let childStderr = '';

		beforeAll(async () => {
			port = await availablePort();
			directory = await mkdtemp(join(tmpdir(), 'media-studio-quality-'));
			const mediaPath = join(directory, 'valid.mp4');
			const encoded = spawnSync(
				'ffmpeg',
				[
					'-nostdin',
					'-hide_banner',
					'-loglevel',
					'error',
					'-f',
					'lavfi',
					'-i',
					'color=c=blue:s=1280x720:r=24:d=1',
					'-f',
					'lavfi',
					'-i',
					'sine=frequency=440:sample_rate=48000:duration=1',
					'-c:v',
					'libx264',
					'-pix_fmt',
					'yuv420p',
					'-c:a',
					'aac',
					'-shortest',
					'-movflags',
					'+faststart',
					mediaPath
				],
				{ encoding: 'utf8' }
			);
			if (encoded.status !== 0) throw new Error(encoded.stderr);
			validMedia = await readFile(mediaPath);
			process = spawn('python3', ['workers/quality/inspector.py'], {
				env: { ...globalThis.process.env, PORT: String(port), BIND_HOST: '127.0.0.1' },
				stdio: ['ignore', 'pipe', 'pipe']
			});
			childStderr = '';
			childStdout = '';
			process.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
				childStdout += chunk;
			});
			process.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
				childStderr += chunk;
			});
			await waitUntilReady(port, 25_000, () => {
				const outTail = childStdout.slice(-2000);
				const errTail = childStderr.slice(-2000);
				return (
					` (python inspector pid=${process?.pid ?? 'unknown'}` +
					` exitCode=${process?.exitCode ?? 'running'}` +
					` signalCode=${process?.signalCode ?? 'none'}` +
					` stdoutTail=${outTail ? JSON.stringify(outTail) : '<empty>'}` +
					` stderrTail=${errTail ? JSON.stringify(errTail) : '<empty>'})`
				);
			});
		}, 60_000);

		afterAll(async () => {
			process?.kill('SIGTERM');
			if (directory) await rm(directory, { recursive: true, force: true });
		});

		it('proves exact bytes, ffprobe metadata, and a full ffmpeg decode', async () => {
			const response = await fetch(`http://127.0.0.1:${port}/inspect`, {
				method: 'POST',
				headers: { 'content-length': String(validMedia.byteLength) },
				body: toArrayBuffer(validMedia)
			});

			expect(response.status).toBe(200);
			await expect(response.json()).resolves.toMatchObject({
				byteLength: validMedia.byteLength,
				inspection: {
					container: 'mp4',
					videoCodec: 'h264',
					pixelFormat: 'yuv420p',
					audioCodec: 'aac',
					width: 1280,
					height: 720,
					framesPerSecond: 24,
					decodedFrameCount: 24,
					containerIntegrity: 'verified',
					decodeIntegrity: 'verified',
					corruptionDetected: false,
					truncationDetected: false
				},
				inspector: { id: 'ffmpeg-full-decode-container' }
			});
		});

		it('rejects truncated media instead of manufacturing passed evidence', async () => {
			const truncated = validMedia.slice(0, Math.floor(validMedia.byteLength / 2));
			const response = await fetch(`http://127.0.0.1:${port}/inspect`, {
				method: 'POST',
				headers: { 'content-length': String(truncated.byteLength) },
				body: toArrayBuffer(truncated)
			});

			expect(response.status).toBe(422);
		});
	}
);

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	return copy.buffer;
}

async function availablePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			if (!address || typeof address === 'string') return reject(new Error('port_unavailable'));
			server.close((error) => (error ? reject(error) : resolve(address.port)));
		});
	});
}

async function waitUntilReady(
	port: number,
	timeoutMs = 10_000,
	explainTimeout?: () => string
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let lastError = 'no attempt recorded';
	while (Date.now() < deadline) {
		try {
			await fetch(`http://127.0.0.1:${port}/health`);
			return;
		} catch (error) {
			const cause = (error as { cause?: { code?: string } })?.cause;
			lastError = `${(error as Error)?.message ?? 'unknown'}${cause?.code ? ` (code ${cause.code})` : ''}`;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}
	const detail = explainTimeout?.() ?? '';
	throw new Error(
		`quality_inspector_start_timeout after ${timeoutMs}ms waiting for /health on port ${port}` +
			` (lastProbeError: ${lastError})${detail}`
	);
}
