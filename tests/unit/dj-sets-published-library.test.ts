// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createShowrunnerLibrary } from '../../scripts/dj-sets-showrunner-library.mts';

it('searches the public catalogue without credentials and keys each observed rendition separately', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-published-library-'));
	try {
		const row = {
			contentDid: 'did:test:friendsgiving',
			title: 'FriendsgivingBumper_1 (Branded)',
			creatorName: 'Fixture Artist',
			genre: null,
			durationSeconds: 52.5,
			updatedAt: '2026-11-26T03:55:09.668Z'
		};
		const fetchFn = vi.fn<typeof fetch>(async () =>
			Response.json({ success: true, items: [row], total: 90, totalPages: 2 }));
		const library = createShowrunnerLibrary({
			out, catalog: async () => ({ items: [] }), admit: async (item) => item, fetchFn
		});
		const query = { q: 'Friendsgiving', kind: 'bumper', offset: 0, cacheOnly: false, published: true };
		const first = await library.list(query);
		expect(first).toMatchObject({
			source: 'published', nextOffset: 50, items: [{
				name: row.title, kind: 'bumper', contentDid: row.contentDid, durationSeconds: 52.5
			}]
		});
		expect(first.items[0]).not.toHaveProperty('mediaDid');
		const [url, request] = fetchFn.mock.calls[0];
		expect(String(url)).toMatch(/\/api\/public\/branded\?q=Friendsgiving&page=1&limit=50$/u);
		expect(new Headers(request?.headers).has('cookie')).toBe(false);
		expect(new Headers(request?.headers).has('authorization')).toBe(false);
		row.updatedAt = '2026-11-27T03:55:09.668Z';
		const second = await library.list(query);
		expect(second.items[0].key).not.toBe(first.items[0].key);
		const cache = await library.list({ ...query, cacheOnly: true });
		expect(cache).toMatchObject({ source: 'cached' });
		expect(cache.items.map(({ key }) => key)).toContain(second.items[0].key);
		expect(fetchFn).toHaveBeenCalledTimes(2);
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});
