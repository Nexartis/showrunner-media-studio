// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { localProjectPayloadSha256 } from '$lib/server/local-sqlite';

const runFile = promisify(execFile);
const roots: string[] = [];
const script = resolve('scripts/project-transfer.mjs');

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('project transfer export', () => {
	it('replays identical output, refuses conflicting destinations, and cleans stages', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-export-'));
		roots.push(root);
		const destination = join(root, 'project.media-studio.json');
		const payload = {
			project: { id: 'project-one', tenant_ref: 'local-musicvideoshow' },
			projectSpecs: [],
			outbox: [],
			fixtureSpecs: [],
			fixtureJobs: [],
			fixtureRevisions: [],
			mediaArtifacts: [],
			mediaEvidence: [],
			approvals: [],
			receipts: [],
			handoffs: [],
			referenceAssets: [],
			referenceArtifacts: [],
			artifacts: []
		};
		const bundle = {
			schema: 'media-studio-local-project/v2',
			projectId: 'project-one',
			tenantRef: 'local-musicvideoshow',
			exportedAt: new Date().toISOString(),
			payloadSha256: localProjectPayloadSha256(payload),
			payload
		};
		const server = createServer((_request, response) => {
			response.setHeader('content-type', 'application/json');
			response.end(JSON.stringify({ ...bundle, exportedAt: new Date().toISOString() }));
		});
		await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('test_server_address_missing');
		const env = { ...process.env, MEDIA_STUDIO_LOCAL_URL: `http://127.0.0.1:${address.port}` };
		try {
			const first = JSON.parse(
				(await runFile(process.execPath, [script, 'export', 'project-one', destination], { env }))
					.stdout
			);
			expect(first.idempotentReplay).toBeUndefined();
			const replay = JSON.parse(
				(await runFile(process.execPath, [script, 'export', 'project-one', destination], { env }))
					.stdout
			);
			expect(replay).toMatchObject({
				idempotentReplay: true,
				payloadSha256: bundle.payloadSha256
			});

			writeFileSync(
				destination,
				JSON.stringify({ projectId: bundle.projectId, payloadSha256: bundle.payloadSha256 })
			);
			await expect(
				runFile(process.execPath, [script, 'export', 'project-one', destination], { env })
			).rejects.toThrow('project_bundle_manifest_invalid');

			writeFileSync(destination, JSON.stringify({ projectId: 'someone-else', payloadSha256: 'b' }));
			await expect(
				runFile(process.execPath, [script, 'export', 'project-one', destination], { env })
			).rejects.toThrow('project_bundle_manifest_invalid');
			expect(readdirSync(root).filter((name) => name.includes('.tmp-'))).toEqual([]);
		} finally {
			server.close();
		}
	}, 30_000);
});
