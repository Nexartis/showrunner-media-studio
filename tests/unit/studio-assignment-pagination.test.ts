// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';
import type { StoredDesktopShowrunnerSession } from '../../src/lib/server/local-showrunner-session';
import { fetchAllRemoteAssignments } from '../../src/lib/server/showrunner-branded-upload';

const session = {
	schemaVersion: 1,
	plane: 'dev',
	email: 'fixture@example.invalid',
	accessToken: 'fixture',
	refreshToken: 'fixture',
	showrunnerDid: null,
	showrunnerSlug: null,
	showrunnerName: null,
	siteSlug: null,
	siteLabel: null,
	showrunnerBaseUrl: null,
	role: null,
	connectedAt: '2026-01-01T00:00:00Z',
	updatedAt: '2026-01-01T00:00:00Z'
} satisfies StoredDesktopShowrunnerSession;

function read(page: (i: number) => unknown) {
	let i = 0;
	const request = vi.fn(async () => Response.json(page(i++)));
	return fetchAllRemoteAssignments('https://test.invalid', session, request);
}

const rows = (page: number) => Array.from({ length: 200 }, (_, n) => ({
	contentDid: 'did:example:fixture-' + (page * 200 + n)
}));

describe('assignment evidence before branded uploads', () => {
	it('accepts an explicit empty result', async () => {
		const result = await read(() => ({ success: true, data: [] }));
		expect(result.byContentDid.size).toBe(0);
	});

	it('holds uploads on incomplete or failed assignment results', async () => {
		for (const body of [{ success: false, data: [] }, { success: true }, { success: true, data: [{}] }]) {
			await expect(read(() => body)).rejects.toThrow('Incomplete assignment');
		}
	});

	it('holds when pagination repeats or exceeds the safety limit', async () => {
		await expect(read(() => ({ success: true, data: rows(0) }))).rejects.toThrow('pagination');
		await expect(read((i) => ({ success: true, data: rows(i) }))).rejects.toThrow('pagination');
	});

	it('uses all pages with a complete final response', async () => {
		const result = await read((i) => ({ success: true, data: i ? rows(i).slice(0, 1) : rows(0) }));
		expect(result.byContentDid.size).toBe(201);
	});
});
