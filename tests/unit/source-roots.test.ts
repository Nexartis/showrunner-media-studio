// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { parseSourceRoots } from '../../src/lib/server/local-sqlite/source-roots.ts';

describe('parseSourceRoots', () => {
	it('refuses malformed JSON with the classified refusal, never a native SyntaxError', () => {
		for (const raw of ['[', '{', 'nope', '["/tmp/a"', 'undefined']) {
			let thrown: unknown;
			try {
				parseSourceRoots(raw);
				throw new Error(`expected refusal for raw=${raw}`);
			} catch (error) {
				thrown = error;
			}
			expect(thrown, `raw=${raw}`).toBeInstanceOf(Error);
			expect((thrown as Error).message, `raw=${raw}`).toBe('source_media_roots_invalid');
			expect((thrown as Error).name, `raw=${raw}`).not.toBe('SyntaxError');
		}
	});

	it('refuses structurally invalid roots with the same classified refusal', () => {
		for (const raw of ['null', '{}', '"a"', '[1]', '["relative/path"]', '["/ok\\u0000bad"]']) {
			expect(() => parseSourceRoots(raw), `raw=${raw}`).toThrowError('source_media_roots_invalid');
		}
	});

	it('returns no roots for absent configuration and dedupes absolute roots', () => {
		expect(parseSourceRoots(undefined)).toEqual([]);
		expect(parseSourceRoots('')).toEqual([]);
		expect(parseSourceRoots('[]')).toEqual([]);
		expect(parseSourceRoots('["/tmp/a", "/tmp/a", "/tmp/b"]')).toEqual(['/tmp/a', '/tmp/b']);
	});
});
