// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createShowCompilerEngine } from '../../src/lib/server/show-compiler/engine.ts';
import { readBroadcastStateFile } from '../../src/lib/server/showrunner-wheel-publish.ts';

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe('studio state hardening (EMFILE & compId reuse)', () => {
	it('returns empty broadcast state only on ENOENT and throws on non-ENOENT when requireValid is true', () => {
		const dir = mkdtempSync(join(tmpdir(), 'studio-bstate-'));
		tempDirs.push(dir);
		expect(readBroadcastStateFile(dir, true)).toEqual({});

		// Create a directory at the broadcast-publish-state.json path to trigger a non-ENOENT read error (EISDIR).
		mkdirSync(join(dir, 'broadcast-publish-state.json'));
		expect(() => readBroadcastStateFile(dir, true)).toThrow(/Restore the unreadable broadcast state/u);
		expect(readBroadcastStateFile(dir, false)).toEqual({});
	});

	it('skips compilation IDs already persisted in broadcast-publish-state.json when creating a compilation', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'studio-compid-'));
		tempDirs.push(dir);
		const now = new Date().toISOString();
		writeFileSync(
			join(dir, 'catalog-v2.json'),
			JSON.stringify({ schema: 'aimvs-dj-sets-catalog/v2', generatedAt: now, items: [] })
		);
		writeFileSync(
			join(dir, 'state-v2.json'),
			JSON.stringify({ schema: 'aimvs-dj-sets-state/v2', revision: 1, updatedAt: now, comps: [] })
		);
		writeFileSync(
			join(dir, 'broadcast-publish-state.json'),
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				updatedAt: now,
				records: {
					'comp-07': { compId: 'comp-07', phase: 'published_to_broadcaster' }
				}
			})
		);

		const engine = createShowCompilerEngine({ out: dir, repoRoot: process.cwd() });
		const res = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/compilations', {
				method: 'POST',
				headers: { origin: 'http://127.0.0.1', 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Next Show', revision: 1 })
			}),
			'compilations'
		);
		expect(res.status).toBe(201);
		const body = (await res.json()) as { compilation?: { id?: string } };
		expect(body.compilation?.id).toBe('comp-08');
	});

	it('does not overwrite an existing state-v2.json during initialization', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'studio-seed-'));
		tempDirs.push(dir);
		const now = new Date().toISOString();
		const original = JSON.stringify({
			schema: 'aimvs-dj-sets-state/v2',
			revision: 42,
			updatedAt: now,
			comps: [{ id: 'comp-01', name: 'Keep Me', title: 'Keep Me', clipIds: [], items: [] }]
		});
		writeFileSync(join(dir, 'state-v2.json'), original);

		const engine = createShowCompilerEngine({ out: dir, repoRoot: process.cwd() });
		const res = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/state', {
				headers: { origin: 'http://127.0.0.1' }
			}),
			'state'
		);
		expect(res.status).toBe(200);
		expect(readFileSync(join(dir, 'state-v2.json'), 'utf8')).toBe(original);
	});
});
