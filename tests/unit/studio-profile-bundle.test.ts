// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
	exportStudioProfileBundle,
	importStudioProfileBundle,
	STUDIO_PROFILE_BUNDLE_SCHEMA,
	StudioProfileBundleError
} from '../../src/lib/server/studio-profile-bundle';
import { saveAgentBackendConfig } from '../../src/lib/server/agent-os/agent-backend';
import { upsertCreatorAttribution, listCreatorAttributions } from '../../src/lib/server/creator-attributions';
import { openBrandingReviewStore } from '../../src/lib/server/branding-reviews';
import { CatalogIntelligenceStore, catalogIntelligenceDbPath } from '../../src/lib/server/catalog-intelligence/store';
import { addOrUpdateStorageLocation, readStorageLocations } from '../../src/lib/server/storage-locations';
import { writeStoredDesktopSession } from '../../src/lib/server/local-showrunner-session';

const tempDirs: string[] = [];
const savedEnv = { ...process.env };

function makeMachineEnv(label: string) {
	const root = mkdtempSync(join(tmpdir(), `studio-migration-${label}-`));
	tempDirs.push(root);
	const intake = join(root, 'intake');
	const artifacts = join(root, 'artifacts');
	const compilerOut = join(artifacts, 'dj-sets-drafts-v2');
	const mediaMount = join(root, 'media-vault');
	mkdirSync(intake, { recursive: true });
	mkdirSync(compilerOut, { recursive: true });
	mkdirSync(mediaMount, { recursive: true });
	const env = {
		...process.env,
		MEDIA_STUDIO_DESKTOP_INTAKE_ROOT: intake,
		MEDIA_STUDIO_ARTIFACT_ROOT: artifacts,
		DJ_SETS_OUT: compilerOut,
		MEDIA_STUDIO_STORAGE_CONFIG_PATH: join(root, 'storage-locations.json'),
		MEDIA_STUDIO_BRANDING_DB_PATH: join(root, 'branding-reviews.db'),
		MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH: join(root, 'showrunner-connection.json'),
		MEDIA_STUDIO_AGENT_OS_DIR: join(root, 'agent-os'),
		SIGNAL_DB_PATH: join(root, 'signal.sqlite')
	};
	return { root, intake, artifacts, compilerOut, mediaMount, env };
}

function applyProcessEnv(env: Record<string, string | undefined>) {
	for (const key of [
		'MEDIA_STUDIO_DESKTOP_INTAKE_ROOT',
		'MEDIA_STUDIO_ARTIFACT_ROOT',
		'DJ_SETS_OUT',
		'MEDIA_STUDIO_STORAGE_CONFIG_PATH',
		'MEDIA_STUDIO_BRANDING_DB_PATH',
		'MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH',
		'MEDIA_STUDIO_AGENT_OS_DIR',
		'SIGNAL_DB_PATH'
	]) {
		if (env[key] === undefined) delete process.env[key];
		else process.env[key] = env[key];
	}
}

afterEach(() => {
	applyProcessEnv(savedEnv);
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('Portable Showrunner Studio Configuration & Data Bundle (Machine Migration)', () => {
	it('exports presets, compilations, attributions, reviews & dossiers with ZERO secrets and restores cleanly onto a fresh machine', () => {
		const machineA = makeMachineEnv('machine-a');
		applyProcessEnv(machineA.env);

		// Populate Machine A with Showrunner session (containing sensitive tokens), API keys, storage, compilations, attributions, reviews & catalog dossier
		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'curator@indiecinema.tv',
				showrunnerDid: 'did:webvh:indiecinema.tv:showrunner:main',
				showrunnerSlug: 'indiecinema',
				showrunnerName: 'Indie Cinema Network',
				showrunnerBaseUrl: 'https://indiecinema.tv',
				siteSlug: 'main',
				siteLabel: 'Indie Cinema Main',
				role: 'owner',
				accessToken: 'fixture-access-token-must-never-export',
				refreshToken: 'fixture-refresh-token-must-never-export',
				connectedAt: new Date().toISOString(),
				updatedAt: new Date().toISOString()
			},
			machineA.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH
		);

		saveAgentBackendConfig(
			{
				provider: 'gemini',
				geminiModel: 'gemini-2.5-pro',
				geminiApiKey: 'fixture-gemini-key-must-never-export'
			},
			machineA.env.MEDIA_STUDIO_AGENT_OS_DIR
		);

		addOrUpdateStorageLocation({
			label: 'Indie Vault',
			roles: ['media_library'],
			kind: 'local',
			path: machineA.mediaMount,
			enabled: true
		});

		writeFileSync(
			join(machineA.compilerOut, 'state-v2.json'),
			JSON.stringify({
				schema: 'aimvs-dj-sets-state/v2',
				revision: 7,
				comps: [
					{
						id: 'comp-01',
						title: 'Midnight Sci-Fi Shorts',
						targetMinutes: 60,
						defaultTransitionTemplate: 'dramatic_breath',
						items: [{ id: 'clip-1', kind: 'clip', transitionToNext: { visualEffect: 'pixelize', effectDurationSeconds: 0.8 } }]
					}
				]
			})
		);

		upsertCreatorAttribution(
			{
				displayName: 'Nova Director',
				handle: 'X: @novadirector',
				platform: 'X'
			},
			machineA.env.MEDIA_STUDIO_BRANDING_DB_PATH
		);

		const reviewStore = openBrandingReviewStore(machineA.env.MEDIA_STUDIO_BRANDING_DB_PATH);
		try {
			reviewStore.upsert({
				sourceSha256: 'a'.repeat(64),
				sourcePath: '/tmp/nova-film.mp4',
				title: 'Orbital Echoes',
				artist: 'Nova Director',
				handle: 'X: @novadirector',
				platform: 'X',
				template: 'collection-standard',
				decision: 'approved',
				note: 'Clean 1080p',
				reviewerName: 'Curator',
				researchStatus: 'verified',
				research: {},
				isPremiere: true
			});
		} finally {
			reviewStore.close();
		}

		const ciDbA = catalogIntelligenceDbPath(machineA.artifacts);
		const ciStore = new CatalogIntelligenceStore(ciDbA);
		ciStore.close();
		const rawCiA = new Database(ciDbA);
		try {
			rawCiA
				.prepare(
					`INSERT INTO catalog_items (item_key, title, creator_name, kind, format, genre, duration_seconds, availability, primary_source_type, primary_source_name, primary_source_base_url, description, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
				)
				.run(
					'did:webvh:indiecinema.tv:content:orbital-echoes',
					'Orbital Echoes',
					'Nova Director',
					'clip',
					'short_film',
					'sci_fi',
					312,
					'remote_downloadable',
					'showrunner',
					'Indie Cinema Network',
					'https://indiecinema.tv',
					'A lone astronaut intercepts a 1977 Voyager transmission.',
					new Date().toISOString()
				);
		} finally {
			rawCiA.prepare('UPDATE catalog_items SET prior_episodes_json=?, playlist_appearances=8, never_aired=1, airing_count=7')
				.run(JSON.stringify(['Private episode']));
			rawCiA.close();
		}

		writeFileSync(join(machineA.compilerOut, 'broadcast-history.json'), JSON.stringify({ title: 'Private episode' }));
		// 1. Export portable bundle from Machine A
		const bundle = exportStudioProfileBundle({
			runtimeEnv: machineA.env,
			uiPreferences: {
				showrunner_studio_prefs: { splitMode: 'equal', curatorReservePercent: 15 }
			}
		});
		expect(bundle.payload.showCompiler.broadcastHistory).toBeNull();

		expect(bundle.schema).toBe(STUDIO_PROFILE_BUNDLE_SCHEMA);
		expect(bundle.secretsIncluded).toBe(false);
		expect(bundle.counts.compilations).toBe(1);
		expect(bundle.counts.creatorAttributions).toBe(1);
		expect(bundle.counts.brandingReviews).toBe(1);
		expect(bundle.counts.catalogIntelligenceItems).toBe(1);

		// Security invariant: ZERO secrets/tokens/API keys anywhere in exported JSON
		const serialized = JSON.stringify(bundle);
		expect(serialized).not.toContain('Private episode');
		expect(bundle.payload.catalogIntelligence.items[0]).toMatchObject({
			airing_count: 0, playlist_appearances: 0, never_aired: 0, prior_episodes_json: '[]'
		});
		const shared = new CatalogIntelligenceStore(ciDbA);
		try {
			expect(shared.listAll()[0]).toMatchObject({ airingCount: 0, priorEpisodes: [], neverAired: false });
			expect(shared.search({ neverAired: true }).total).toBe(0);
			expect(shared.search({ neverAired: false }).total).toBe(0);
		} finally {
			shared.close();
		}
		expect(serialized).not.toContain('fixture-access-token-must-never-export');
		expect(serialized).not.toContain('fixture-refresh-token-must-never-export');
		expect(serialized).not.toContain('fixture-gemini-key-must-never-export');

		// Tamper guard: modifying 1 char breaks checksum verification
		const tampered = JSON.parse(serialized);
		tampered.payload.identity.showrunnerName = 'Tampered';
		expect(() => importStudioProfileBundle(tampered, { dryRun: true })).toThrow(StudioProfileBundleError);

		// 2. Restore onto brand-new empty Machine B
		const machineB = makeMachineEnv('machine-b');
		applyProcessEnv(machineB.env);

		const preview = importStudioProfileBundle(bundle, {
			dryRun: true,
			runtimeEnv: machineB.env
		});
		expect(preview.ok).toBe(true);
		expect(preview.dryRun).toBe(true);
		expect(preview.restored.compilations).toBe(1);
		expect(preview.restored.creatorAttributions).toBe(1);
		expect(preview.restored.catalogIntelligenceItems).toBe(1);
		expect(preview.nextSteps.some((s) => s.includes('Indie Cinema Network'))).toBe(true);

		const applied = importStudioProfileBundle(bundle, {
			mode: 'merge',
			runtimeEnv: machineB.env
		});
		expect(applied.ok).toBe(true);
		expect(applied.dryRun).toBe(false);
		expect(applied.backupPath && existsSync(applied.backupPath)).toBe(true);
		expect(applied.restored.compilations).toBe(1);
		expect(applied.restored.creatorAttributions).toBe(1);
		expect(applied.restored.brandingReviews).toBe(1);
		expect(applied.restored.catalogIntelligenceItems).toBe(1);
		expect(applied.restored.storageLocations).toBe(1);
		expect(applied.restored.agentBackend).toBe(true);

		// Verify Machine B actually persisted every restored artifact cleanly
		const restoredState = JSON.parse(readFileSync(join(machineB.compilerOut, 'state-v2.json'), 'utf8'));
		expect(restoredState.comps[0].title).toBe('Midnight Sci-Fi Shorts');
		expect(listCreatorAttributions(machineB.env.MEDIA_STUDIO_BRANDING_DB_PATH)[0].displayName).toBe('Nova Director');
		expect(readStorageLocations()[0].label).toBe('Indie Vault');

		const ciDbB = catalogIntelligenceDbPath(machineB.artifacts);
		const rawCiB = new Database(ciDbB, { readonly: true });
		try {
			const hit = rawCiB
				.prepare(`SELECT title, creator_name FROM catalog_items WHERE item_key = ?`)
				.get('did:webvh:indiecinema.tv:content:orbital-echoes') as { title?: string; creator_name?: string } | undefined;
			expect(hit?.title).toBe('Orbital Echoes');
			expect(hit?.creator_name).toBe('Nova Director');
		} finally {
			rawCiB.close();
		}
	});
});
