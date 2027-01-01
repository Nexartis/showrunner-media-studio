// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeStudioAction } from '../../src/lib/server/agent-os/action-registry';
import { AgentOsSessionHub } from '../../src/lib/server/agent-os/session-hub';

const itemId = 'clip-a';
const correction = 'compiler_corrections_manage';
const macro = 'studio_workflow_point_and_fix';
const point = { station: 'compiler', caption: 'Review clip', selectItemId: itemId };
const patch = { creatorName: 'First artist' };
let out: string;
let hub: AgentOsSessionHub;

beforeEach(() => {
	out = mkdtempSync(join(tmpdir(), 'studio-metadata-revision-'));
	hub = new AgentOsSessionHub(join(out, 'agent.db'));
	hub.setDrivingMode('codrive');
});

afterEach(() => {
	hub.close();
	rmSync(out, { recursive: true, force: true });
});

function call(name: string, args: unknown) {
	return invokeStudioAction(name, args, {
		hub,
		agentId: 'metadata-agent',
		agentLabel: 'Metadata agent',
		transport: 'http-mcp',
		runtimeEnv: { DJ_SETS_OUT: out }
	});
}

async function read() {
	const result = await call(correction, { action: 'get', itemId });
	expect(result.ok).toBe(true);
	return result.result;
}

describe('Agent OS metadata revision contract', () => {
	it('uses the observed revision for writes, including zero, and reads back the result', async () => {
		expect(await read()).toMatchObject({ revision: 0, entry: null });
		const first = await call(correction, { action: 'set', itemId, patch, expectedRevision: 0 });
		expect(first.result?.revision).toBe(1);
		const next = await call(macro, {
			...point,
			compilerFix: { itemId, expectedRevision: 1, patch: { genre: 'Jazz' } }
		});
		expect(next.result?.compilerFix).toMatchObject({ revision: 2 });
		expect(await read()).toMatchObject({ revision: 2, entry: { ...patch, genre: 'Jazz' } });
		const cleared = await call(correction, { action: 'clear', itemId, expectedRevision: 2 });
		expect(cleared.ok).toBe(true);
		expect(await read()).toMatchObject({ revision: 3, entry: null });
	});

	it('refuses stale set, clear and point-and-fix without navigation or refresh', async () => {
		const previous = await read();
		const expectedRevision = previous?.revision;
		const newer = { creatorName: 'Reviewed artist' };
		expect(
			(await call(correction, { action: 'set', itemId, expectedRevision, patch: newer })).ok
		).toBe(true);
		const dispatch = vi.spyOn(hub, 'dispatchUiCommand');
		const cursor = vi.spyOn(hub, 'setAgentCursor');
		for (const [name, args] of [
			[correction, { action: 'set', itemId, expectedRevision, patch }],
			[correction, { action: 'clear', itemId, expectedRevision }],
			[macro, { ...point, compilerFix: { itemId, expectedRevision, patch } }]
		] as const) {
			cursor.mockClear();
			const refused = await call(name, args);
			expect(cursor).not.toHaveBeenCalled();
			expect(refused).toMatchObject({
				ok: false,
				error: { code: 'corrections_revision_mismatch' },
				receipt: { status: 'refused' }
			});
			expect(await read()).toMatchObject({ revision: 1, entry: newer });
		}
		expect(dispatch).not.toHaveBeenCalled();
	});

	it('rejects missing revisions, unknown or empty patches and mixed writes before side effects', async () => {
		const dispatch = vi.spyOn(hub, 'dispatchUiCommand');
		const write = { itemId, expectedRevision: 0, patch };
		const invalid = [
			{ itemId, patch },
			{ ...write, expectedRevision: -1 },
			{ ...write, patch: {} },
			{ ...write, patch: { mediaDid: 'unsupported' } },
			{ ...write, patch: { ...patch, splitSheetDid: 'unsupported' } }
		];
		for (const bad of invalid) {
			expect((await call(correction, { action: 'set', ...bad })).error?.code).toBe(
				'invalid_request'
			);
			expect((await call(macro, { ...point, compilerFix: bad })).error?.code).toBe(
				'invalid_request'
			);
		}
		expect((await call(correction, { action: 'clear', itemId })).error?.code).toBe(
			'invalid_request'
		);
		const mixed = await call(macro, {
			...point,
			brandingFix: { sourceSha256: 'a'.repeat(64), title: 'New title' },
			compilerFix: write
		});
		expect(mixed.error?.code).toBe('invalid_request');
		expect(dispatch).not.toHaveBeenCalled();
		expect(await read()).toMatchObject({ revision: 0, entry: null });
	});
});
