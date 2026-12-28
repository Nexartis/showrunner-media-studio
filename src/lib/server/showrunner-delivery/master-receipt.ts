// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isPathWithinMediaBoundary } from '../media-boundary.ts';

interface MasterSelection {
	artifactRoot: string;
	artifactPath: string;
	artifactSha256: unknown;
	record: { projectId: string; revision: number; sha256: string };
	durationSeconds: number;
	fps: number;
}

/**
 * Accept only a promoted full render of the current saved revision. Both
 * delivery and submission re-hash the selected file before using the DID port.
 * Never infer purpose from the file name or duration alone.
 */
export function matchesDjMixMaster(input: MasterSelection): boolean {
	const { artifactPath, artifactRoot, artifactSha256, record, durationSeconds, fps } = input;
	if (typeof artifactSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(artifactSha256)) return false;
	try {
		const directory = dirname(resolve(artifactPath));
		const renderId = basename(directory);
		const expected = join(realpathSync(artifactRoot), 'dj-mixes', renderId, 'output.mp4');
		if (
			!isPathWithinMediaBoundary(artifactPath, [artifactRoot]) ||
			realpathSync(artifactPath) !== expected ||
			resolve(artifactPath) !== join(resolve(artifactRoot), 'dj-mixes', renderId, 'output.mp4')
		)
			return false;
		const output = lstatSync(artifactPath);
		if (!output.isFile() || !output.size) return false;
		const read = (name: string) => {
			const path = join(directory, name);
			const info = lstatSync(path);
			if (!info.isFile() || info.size > 16 * 1024 * 1024)
				throw new Error('Invalid render evidence');
			return readFileSync(path, 'utf8');
		};
		const raw = read('render-request.json');
		const request = JSON.parse(raw);
		const digest = createHash('sha256').update(raw).digest('hex');
		const plan = request.plan;
		const source = plan.sourceRevision;
		const evidence = JSON.parse(read('artifact-evidence.json'));
		if (
			renderId !== plan.mixId + '-' + digest.slice(0, 16) ||
			source.projectId !== record.projectId ||
			source.revision !== record.revision ||
			source.sha256 !== record.sha256 ||
			plan.durationSeconds !== durationSeconds ||
			plan.video.fps !== fps ||
			evidence.sha256 !== artifactSha256 ||
			evidence.byteLength !== output.size
		)
			return false;

		// Encoded assembly rejects bounded requests at render and binds the
		// measured frame clock and packet-verified audio to the same bytes.
		if (request.schema === 'aimvs-dj-mix-assembly-request/v1' && plan.encodedAssembly) {
			const verified = JSON.parse(read('assembly-verification.json'));
			return (
				verified.schema === 'aimvs-dj-mix-assembly-verification/v1' &&
				verified.strictDecode === true &&
				verified.requestSha256 === digest &&
				verified.outputSha256 === artifactSha256 &&
				verified.fps === fps &&
				verified.frameCount === plan.encodedAssembly.frameCount &&
				Math.abs(verified.frameCount / fps - durationSeconds) <= 1 / fps
			);
		}
		return (
			request.schema === 'aimvs-dj-mix-render-request/v2' &&
			request.verificationVersion === 3 &&
			request.purpose === 'master' &&
			request.durationSeconds === durationSeconds &&
			evidence.requestSha256 === digest &&
			Number.isFinite(evidence.durationSeconds) &&
			Math.abs(evidence.durationSeconds - durationSeconds) <= Math.max(0.15, 2 / fps)
		);
	} catch {
		// Missing, incomplete and legacy evidence requires a fresh full export.
		return false;
	}
}
