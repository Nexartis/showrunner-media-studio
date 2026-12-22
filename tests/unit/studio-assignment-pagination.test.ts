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

	it('paginates production-scale catalogs beyond 3,000 assignments without failing', async () => {
		const result = await read((i) => ({
			success: true,
			data: i < 16 ? rows(i) : rows(i).slice(0, 190)
		}));
		expect(result.byContentDid.size).toBe(3390);
	});

	it('merges distinct SCID-equivalent historical rows conservatively while still rejecting exact duplicate DIDs', async () => {
		const scidA = 'did:webvh:QmYqxwYBQ8DSMcbY6CyaSrx6c6DLKRsNKQZ32eNAH8LeMn:did.ocmeregistry.com:content:legacy-e53fa5fe5f8b6761';
		const scidB = 'did:webvh:QmSVWdz68fpeays7dyETBWXni4TYwTmejF5tzxEXvtwjdx:did.ocmeregistry.com:content:legacy-e53fa5fe5f8b6761';
		const approved = {
			contentDid: scidA,
			status: 'branded_approved',
			brandedMediaDid: 'did:webvh:QmerUWLBy8qrdHKjexKU5eqRXf5RPFjLfUxAz1XA77dcpU:did.ocmeregistry.com:media:upload-d750901d',
			brandedFileHash: 'a'.repeat(64)
		};
		const olderAssigned = {
			contentDid: scidB,
			status: 'assigned',
			brandedMediaDid: null,
			brandedFileHash: null
		};
		const first = await read(() => ({ success: true, data: [approved, olderAssigned] }));
		expect(first.byContentDid.size).toBe(1);
		expect(first.byContentDid.get('did:webvh:did.ocmeregistry.com:content:legacy-e53fa5fe5f8b6761')?.status).toBe(
			'branded_approved'
		);

		// Reverse order + protective hold flags must always win over an empty assigned row
		const flagged = await read(() => ({
			success: true,
			data: [olderAssigned, { ...approved, flagged: true, sourceWithdrawnAt: '2026-09-01T00:00:00Z' }]
		}));
		const merged = flagged.byContentDid.get('did:webvh:did.ocmeregistry.com:content:legacy-e53fa5fe5f8b6761');
		expect(merged?.status).toBe('branded_approved');
		expect(merged?.flagged).toBe(true);
		expect(merged?.sourceWithdrawnAt).toBe('2026-09-01T00:00:00Z');

		// Exact duplicate contentDid across rows still triggers incomplete pagination failure
		await expect(read(() => ({ success: true, data: [approved, approved] }))).rejects.toThrow('pagination');
	});
});
