// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { compileProgram, type Program, type ProgrammingInputs } from '../../scripts/dj-sets-program.mts';
import { formatRuntime, parseRuntimeMinutes, targetFramesForMinutes } from '../../scripts/dj-sets-runtime.mjs';
import { getProgrammingIndex, prepareProgrammingInputs } from '../../scripts/dj-sets-data-cache.mjs';
import { CompilationFitError, planCompilationFit } from '../../src/lib/dj-mix/compilation-fit.ts';

const comp: Program = { id: 'comp-01', name: 'Test', targetMinutes: 30, clipIds: ['video'] };
function inputs(): ProgrammingInputs {
	return {
		catalog: { items: [
			{ id: 'video', kind: 'clip', name: 'Video', path: '/video.mp4', durationSeconds: 120, sha256: 'a'.repeat(64) },
			{ id: 'old', kind: 'bumper', name: 'AIMVS old', path: '/old.mp4', durationSeconds: 15, mtimeMs: 1 },
			{ id: 'new', kind: 'bumper', name: 'AIMVS new', path: '/new.mp4', durationSeconds: 15, mtimeMs: 2 }
		] },
		manifest: null,
		metadata: null
	};
}

describe('DJ Sets Operator-selected runtime', () => {
	it.each([
		['9:12.8', 16584, '9:12.8'],
		['1:31:17.033', 164311, '91:17.033'],
		['45', 81000, '45:00'],
		['0:00.033', 1, '0:00.033']
	])('round-trips %s to the production frame clock', (value, frames, display) => {
		expect(targetFramesForMinutes(parseRuntimeMinutes(value))).toBe(frames);
		expect(formatRuntime(frames / 30)).toBe(display);
	});
	it.each(['0', '-12:15', '1:60', '2:1:03', '1e309', '0:00.001'])('rejects invalid runtime %s', (value) => {
		expect(parseRuntimeMinutes(value)).toBeNull();
	});
});

describe('immutable DJ Sets programming input generations', () => {
	it('preserves the complete plan and digest while sharing one index across previews', () => {
		const raw = inputs();
		const prepared = prepareProgrammingInputs(raw);
		expect(compileProgram(comp, prepared)).toEqual(compileProgram(comp, raw));
		expect(getProgrammingIndex(prepared)).toBe(getProgrammingIndex(prepared));
		expect(getProgrammingIndex(prepared).bumpers.map(({ id }) => id)).toEqual(['new', 'old']);
		expect(raw.catalog.items.map(({ id }) => id)).toEqual(['video', 'old', 'new']);
	});

	it('shares the prepared index with the editor compiler tsx loader', async () => {
		const { tsImport } = await import('tsx/esm/api');
		const alternate = await tsImport('../../scripts/dj-sets-data-cache.mjs', import.meta.url);
		const prepared = prepareProgrammingInputs(inputs());
		expect(alternate.getProgrammingIndex(prepared)).toBe(getProgrammingIndex(prepared));
	});

	it('keeps a snapshot stable after source mutation and a successor sees changed media', () => {
		const raw = inputs();
		const prepared = prepareProgrammingInputs(raw);
		const first = compileProgram(comp, prepared);
		raw.catalog.items[0].durationSeconds = 140;
		raw.catalog.items[0].sha256 = 'b'.repeat(64);
		expect(compileProgram(comp, prepared)).toEqual(first);
		expect(compileProgram(comp, prepareProgrammingInputs(raw)).digest).not.toBe(first.digest);
		expect(Object.isFrozen(prepared.catalog.items[0])).toBe(true);
		expect(Object.isFrozen(raw.catalog.items[0])).toBe(false);
	});

	it('never reuses indices for mutable callers', () => {
		const raw = inputs();
		const first = getProgrammingIndex(raw);
		raw.catalog.items.push({ id: 'added', kind: 'clip', name: 'Added', path: '/added.mp4', durationSeconds: 1 });
		expect(getProgrammingIndex(raw).byId.has('added')).toBe(true);
		expect(first.byId.has('added')).toBe(false);
	});

	it('rejects ambiguous catalogue identity instead of silently choosing the last entry', () => {
		const raw = inputs();
		raw.catalog.items.push({ ...raw.catalog.items[0], path: '/other.mp4' });
		expect(() => prepareProgrammingInputs(raw)).toThrow('catalog_duplicate_id: video');
		expect(() => compileProgram(comp, raw)).toThrow('catalog_duplicate_id: video');
	});

	it('reuses the same derived catalogue index with ten thousand items', () => {
		const raw = inputs();
		for (let index = 0; index < 10_000; index += 1) {
			raw.catalog.items.push({ id: `archive-${index}`, kind: 'clip', name: 'Archive', path: `/${index}.mp4`, durationSeconds: 30 });
		}
		const prepared = prepareProgrammingInputs(raw);
		const index = getProgrammingIndex(prepared);
		expect(index.byId.size).toBe(10_003);
		expect(getProgrammingIndex(prepared).byId).toBe(index.byId);
		expect(compileProgram(comp, prepared)).toEqual(compileProgram(comp, raw));
	});
});

describe('safe compilation frame clock', () => {
	it.each(['target', 'source'] as const)('refuses an unsafe %s frame count', (kind) => {
		try {
			planCompilationFit({
				targetSeconds: kind === 'target' ? Number.MAX_VALUE : 1800,
				fps: 30,
				clips: [{ id: 'video', durationSeconds: kind === 'source' ? Number.MAX_VALUE : 120 }]
			});
			throw new Error('expected refusal');
		} catch (error) {
			expect(error).toBeInstanceOf(CompilationFitError);
			expect((error as CompilationFitError).code).toBe('compilation_fit_invalid_input');
		}
	});
});
