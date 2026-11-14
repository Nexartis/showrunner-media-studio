// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { env } from '$env/dynamic/private';
import type { RequestHandler } from './$types';
import { checkContainment, resolveArtifactRoot } from '$lib/server/media-boundary';
import { SAFE_SEGMENT_PATTERN } from '$lib/server/safe-segment';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../local/_control-plane';

const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const HASH_CHUNK_BYTES = 1024 * 1024;

/**
 * Hash exactly `size` bytes through one already-open descriptor.
 *
 * The digest must be computed from the SAME descriptor that is later streamed:
 * re-opening by path between the hash and the stream is the TOCTOU window an
 * attacker swaps a file inside. A short read, a read error, or a probe that
 * finds bytes past the stat size throws, and the caller refuses as missing.
 */
function sha256Descriptor(fd: number, size: number): string {
	const hash = createHash('sha256');
	const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
	let position = 0;
	while (position < size) {
		const wanted = Math.min(buffer.length, size - position);
		const read = readSync(fd, buffer, 0, wanted, position);
		if (read <= 0) throw new Error('final_wheel_artifact_short_read');
		hash.update(buffer.subarray(0, read));
		position += read;
	}
	const probe = Buffer.allocUnsafe(1);
	if (readSync(fd, probe, 0, 1, position) !== 0) throw new Error('final_wheel_artifact_grew');
	return hash.digest('hex');
}

/**
 * Download the rendered MP4 for one final wheel.
 *
 * The evidence file (`final-wheel.json`) names an absolute `outputPath` for the
 * local renderer. That path is never trusted directly: it is contained against
 * the artifact root with the same symlink-aware boundary the stream route uses,
 * so a tampered record cannot read outside the artifact tree.
 *
 * Containment is not enough: the bytes on disk are served only when they match
 * the approved evidence — the recorded `byteLength` and the recorded SHA-256 —
 * so a truncated or swapped file is refused instead of masquerading as the
 * approved master.
 */
export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const compilationId = event.url.searchParams.get('compilationId')?.trim() ?? '';
	if (!SAFE_SEGMENT_PATTERN.test(compilationId)) {
		return localApiError('compilation_id_invalid', 400, 'The compilation id is invalid');
	}

	const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
	const artifactRoot = resolveArtifactRoot(runtime);
	const compilationsDir = resolve(artifactRoot, 'compilations');
	const wheelPath = resolve(compilationsDir, compilationId, 'final-wheel.json');

	// The id is a safe segment, so this is defence in depth against a symlinked
	// compilation directory rather than path traversal in the id itself.
	const wheelVerdict = checkContainment(wheelPath, [artifactRoot]);
	if (!wheelVerdict.allowed) return artifactMissing();

	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(readFileSync(wheelVerdict.canonical, 'utf8')) as Record<string, unknown>;
	} catch {
		return artifactMissing();
	}

	// The evidence must belong to the compilation that was requested. A record
	// copied from another compilation renders the same bytes under a foreign id;
	// refusing without revealing which part failed keeps B's identity off the
	// wire.
	if (typeof parsed.compilationId !== 'string' || parsed.compilationId !== compilationId) {
		return artifactMissing();
	}

	const artifact =
		parsed.artifact && typeof parsed.artifact === 'object'
			? (parsed.artifact as Record<string, unknown>)
			: null;
	const outputPath = artifact && typeof artifact.outputPath === 'string' ? artifact.outputPath : '';
	if (!outputPath) return artifactMissing();

	const fileVerdict = checkContainment(outputPath, [artifactRoot]);
	if (!fileVerdict.allowed) return artifactMissing();

	// One open for the whole exchange: stat, hash, and stream all read the same
	// descriptor, so the file cannot be swapped between verification and body.
	let fd: number;
	try {
		fd = openSync(fileVerdict.canonical, 'r');
	} catch {
		return artifactMissing();
	}

	let handedOff = false;
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) return artifactMissing();
		const size = stat.size;

		// The record is the approval evidence. A malformed digest or length is a
		// tampered record, not an absent artifact: the bytes cannot be proven to
		// be the approved master, so they are refused rather than streamed.
		const recordedSha256 = artifact?.sha256;
		const recordedByteLength = artifact?.byteLength;
		if (
			typeof recordedSha256 !== 'string' ||
			!SHA256_PATTERN.test(recordedSha256) ||
			typeof recordedByteLength !== 'number' ||
			!Number.isSafeInteger(recordedByteLength) ||
			recordedByteLength < 0
		) {
			return artifactMismatch();
		}
		if (size !== recordedByteLength) return artifactMismatch();

		let digest: string;
		try {
			digest = sha256Descriptor(fd, size);
		} catch {
			return artifactMissing();
		}
		if (digest !== recordedSha256) return artifactMismatch();

		const stream = Readable.toWeb(
			createReadStream(null as unknown as string, { fd, start: 0, autoClose: true })
		) as unknown as ReadableStream;
		const download = event.url.searchParams.get('download') === '1';

		handedOff = true;
		return new Response(stream, {
			status: 200,
			headers: {
				'Content-Type': 'video/mp4',
				'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${compilationId}.mp4"`,
				'Cache-Control': 'no-store',
				'Content-Length': String(size)
			}
		});
	} finally {
		// The stream owns the descriptor once handed off; every refusal closes it.
		if (!handedOff) {
			try {
				closeSync(fd);
			} catch {
				// Already closed or invalid; nothing to release.
			}
		}
	}
};

function artifactMissing(): Response {
	return localApiError(
		'final_wheel_artifact_missing',
		404,
		'The final wheel artifact is not available'
	);
}

function artifactMismatch(): Response {
	return localApiError(
		'final_wheel_artifact_digest_mismatch',
		409,
		'artifact does not match the approved evidence'
	);
}
