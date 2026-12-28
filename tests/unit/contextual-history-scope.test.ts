// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredDesktopShowrunnerSession } from '../../src/lib/server/local-showrunner-session';
import { CONTEXTUAL_CATALOG_SCHEMA } from '../../src/lib/show-compiler/concept-drafter';
import { contextualInventoryScope, getBroadcastHistory } from '../../src/lib/server/showrunner-broadcast-history';
import { contextualCatalogPath, readCachedContextualCatalog, getOrSyncContextualCatalog } from '../../src/lib/server/contextual-catalog';

const read = vi.hoisted(() => vi.fn<() => StoredDesktopShowrunnerSession | null>());
vi.mock('../../src/lib/server/local-showrunner-session', async importOriginal => ({
	...await importOriginal<typeof import('../../src/lib/server/local-showrunner-session')>(),
	readStoredDesktopSession: read,
	ensureFreshDesktopSession: async () => ({ ok: true, session: read() }),
	absorbDesktopSetCookieRotation: () => read(),
	buildDesktopAuthHeaders: () => ({})
}));

const session: StoredDesktopShowrunnerSession = {
	schemaVersion: 1, plane: 'prod', email: 'operator@example.test', accessToken: '', refreshToken: '',
	showrunnerDid: 'did:example:show', showrunnerSlug: 'show', showrunnerName: 'Show',
	siteDid: 'did:example:site', siteSlug: 'site', siteLabel: 'site',
	showrunnerBaseUrl: 'https://show.example.test', role: 'producer',
	connectedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z'
};
let outDir: string;
afterEach(() => {
	rmSync(outDir, { recursive: true, force: true });
	read.mockReset();
});

describe('contextual inventory scope', () => {
	it('blocks legacy disk caches, operator switches, logout and revoked in-memory results', async () => {
		outDir = mkdtempSync(join(tmpdir(), 'scoped-catalog-'));
		read.mockReturnValue(session);
		const store = { schema: CONTEXTUAL_CATALOG_SCHEMA, items: [{ neverAired: true, priorEpisodes: ['Private'] }] };
		writeFileSync(contextualCatalogPath(outDir), JSON.stringify(store));
		expect(readCachedContextualCatalog(outDir)).toBeNull();
		writeFileSync(contextualCatalogPath(outDir), JSON.stringify({
			...store, inventoryScope: contextualInventoryScope(outDir)
		}));
		expect(readCachedContextualCatalog(outDir)?.items).toEqual(store.items);
		read.mockReturnValue({ ...session, siteDid: 'other' });
		expect(readCachedContextualCatalog(outDir)).toBeNull();
		read.mockReturnValue(null);
		expect(readCachedContextualCatalog(outDir)).toBeNull();
		read.mockReturnValue(session);
		await getBroadcastHistory({
			outDir, forceRefresh: true, fetchImpl: async () => new Response(null, { status: 403 })
		});
		expect(readCachedContextualCatalog(outDir)).toBeNull();
	});

	it('does not reuse an outstanding sync when the operator changes', async () => {
		outDir = mkdtempSync(join(tmpdir(), 'scoped-sync-'));
		const loader = vi.fn(async () => { throw new Error('isolated loader'); });
		const options = { outDir, skipRemote: true, skipBranding: true, localCatalogItems: loader };
		read.mockReturnValue(session);
		const first = getOrSyncContextualCatalog(options);
		read.mockReturnValue({ ...session, email: 'other@example.test' });
		const second = getOrSyncContextualCatalog(options);
		await Promise.allSettled([first, second]);
		expect(loader).toHaveBeenCalledTimes(2);
	});
});

it('rejects a late contextual write derived from a replaced playlist inventory', async () => {
	outDir = mkdtempSync(join(tmpdir(), 'scoped-late-'));
	read.mockReturnValue(session);
	const load = async (data: Array<{ id: string }>) => getBroadcastHistory({
		outDir, forceRefresh: true, fetchImpl: async () => Response.json({ data })
	});
	const prior = await load([{ id: 'removed' }]);
	expect(prior.inventoryStamp).toBe(contextualInventoryScope(outDir));
	const current = await load([]);
	expect(current.inventoryStamp).not.toEqual(prior.inventoryStamp);
	writeFileSync(contextualCatalogPath(outDir), JSON.stringify({
		inventoryScope: prior.inventoryStamp, schema: CONTEXTUAL_CATALOG_SCHEMA,
		items: [{ priorEpisodes: ['removed'] }]
	}));
	expect(readCachedContextualCatalog(outDir)).toBeNull();
});
