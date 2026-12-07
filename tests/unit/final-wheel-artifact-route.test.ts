// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GET as getArtifact } from '../../src/routes/api/compilation/final-wheel/artifact/+server';

const tempDirs: string[] = [];
const id = `media-compilation-${'c'.repeat(32)}`;

function localEvent(request: Request, env: Record<string, string> = {}) {
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local', ...env } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: {} }
		}
	} as never;
}

function sha256Hex(content: Buffer): string {
	return createHash('sha256').update(content).digest('hex');
}

describe('final wheel artifact integrity', () => {
	let currentRoot = '';
	let outputPath = '';

	beforeEach(() => {
		currentRoot = mkdtempSync(join(tmpdir(), 'final-wheel-integrity-'));
		tempDirs.push(currentRoot);
		const dir = join(currentRoot, 'compilations', id);
		mkdirSync(dir, { recursive: true });
		outputPath = join(dir, 'output.mp4');
	});

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	function writeWheel(artifact: Record<string, unknown>, recordedId: string = id): void {
		writeFileSync(
			join(currentRoot, 'compilations', id, 'final-wheel.json'),
			JSON.stringify({ schema: 'aimvs-final-wheel/v1', compilationId: recordedId, artifact })
		);
	}

	function artifactEvent(query = `?compilationId=${id}`) {
		return localEvent(
			new Request(`http://localhost/api/compilation/final-wheel/artifact${query}`),
			{ MEDIA_STUDIO_ARTIFACT_ROOT: currentRoot }
		);
	}

	it('streams the bytes only when they match the approved evidence', async () => {
		const content = Buffer.from([0, 1, 2, 3, 4, 5]);
		writeFileSync(outputPath, content);
		writeWheel({ outputPath, sha256: sha256Hex(content), byteLength: content.length });

		const response = await getArtifact(artifactEvent());
		expect(response.status).toBe(200);
		expect(response.headers.get('content-length')).toBe(String(content.length));
		expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...content]);
	});

	it('refuses a truncated artifact with 409 digest mismatch', async () => {
		const content = Buffer.from([0, 1, 2, 3, 4, 5]);
		writeFileSync(outputPath, content.subarray(0, 4));
		writeWheel({ outputPath, sha256: sha256Hex(content), byteLength: content.length });

		const response = await getArtifact(artifactEvent());
		expect(response.status).toBe(409);
		const body = await response.json();
		expect(body).toMatchObject({
			ok: false,
			error: 'final_wheel_artifact_digest_mismatch',
			error_class: 'final_wheel_artifact_digest_mismatch'
		});
		expect(JSON.stringify(body)).not.toContain(currentRoot);
	});

	it('refuses same-size bytes that differ from the approved digest with 409', async () => {
		const content = Buffer.from([0, 1, 2, 3, 4, 5]);
		writeFileSync(outputPath, Buffer.from([9, 9, 9, 9, 9, 9]));
		writeWheel({ outputPath, sha256: sha256Hex(content), byteLength: content.length });

		const response = await getArtifact(artifactEvent());
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'final_wheel_artifact_digest_mismatch'
		});
	});

	it('refuses a malformed recorded digest instead of serving the bytes', async () => {
		const content = Buffer.from([0, 1, 2, 3]);
		writeFileSync(outputPath, content);
		writeWheel({ outputPath, sha256: 'not-a-digest', byteLength: content.length });

		const response = await getArtifact(artifactEvent());
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'final_wheel_artifact_digest_mismatch'
		});
	});

	it('refuses an evidence record copied from another compilation', async () => {
		const content = Buffer.from([0, 1, 2, 3]);
		writeFileSync(outputPath, content);
		writeWheel(
			{ outputPath, sha256: sha256Hex(content), byteLength: content.length },
			`media-compilation-${'d'.repeat(32)}`
		);

		const response = await getArtifact(artifactEvent());
		expect(response.status).toBe(404);
		const body = await response.json();
		expect(body).toMatchObject({
			ok: false,
			error: 'final_wheel_artifact_missing',
			error_class: 'final_wheel_artifact_missing'
		});
		expect(JSON.stringify(body)).not.toContain('media-compilation-dddd');
	});

	it('keeps a missing artifact as 404, not a digest mismatch', async () => {
		writeWheel({ outputPath, sha256: 'a'.repeat(64), byteLength: 4 });

		const response = await getArtifact(artifactEvent());
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'final_wheel_artifact_missing'
		});
	});
});
