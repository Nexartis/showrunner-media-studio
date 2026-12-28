// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { videoDidBindingRecordPath } from '../../src/lib/did/video-did-binding-store.ts';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixDeliverables } from '../../src/lib/dj-mix/deliverables.ts';
import { computeDjMixSplitSheet } from '../../src/lib/dj-mix/split-sheet.ts';
import {
	DjSetsSplitExportError,
	assertDeliverableSplitSheet,
	compileRegistrySharesFile,
	compileSplitSheetCsv
} from '../../src/lib/dj-mix/split-sheet-export.ts';
import {
	DELIVERY_ENV_NAMES,
	DeliveryPortError
} from '../../src/lib/server/showrunner-delivery/port.ts';
import {
	djSetsUploadIdempotencyKey,
	deliverDjSet,
	missingDeliveryEnv
} from '../../src/lib/server/showrunner-delivery/dj-sets-delivery.ts';
import { createDjMixDraftService } from '../../src/lib/server/dj-mix-drafts.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { POST as splitSheetPOST } from '../../src/routes/api/local/dj-mix/split-sheet/+server.ts';
import { POST as submitPOST } from '../../src/routes/api/local/dj-mix/submit/+server.ts';
import {
	GET as deliverGET,
	POST as deliverPOST
} from '../../src/routes/api/local/dj-mix/deliver/+server.ts';

vi.mock('$app/env/private', () => ({}));

function draft() {
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Finalize fixture',
		artist: 'DJ Squircle',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'source-1',
					filePath: '/tmp/source-1.wav',
					sha256: 'a'.repeat(64),
					byteLength: 1000,
					durationSeconds: 600,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{ id: 't1', index: 1, startSeconds: 0, endSeconds: 300, title: 'One', artist: 'Aster' },
			{ id: 't2', index: 2, startSeconds: 300, endSeconds: 600, title: 'Two', artist: 'Borealis' }
		],
		branding: {},
		output: {}
	});
}

function threeWayDraft() {
	const value = draft();
	value.tracks[0].splits = [{ creatorName: 'Aster', role: 'artist', sharePercent: 100 }];
	value.tracks[1].splits = [
		{ creatorName: 'Aster', role: 'producer', sharePercent: 33.3333 },
		{ creatorName: 'Borealis', role: 'artist', sharePercent: 33.3333 },
		{ creatorName: 'Cyan', role: 'vocalist', sharePercent: 33.3334 }
	];
	return value;
}

describe('DJ Sets split-sheet exports', () => {
	it('maps a declared sheet to Registry integer shares that sum exactly to 100', () => {
		const sheet = {
			...computeDjMixSplitSheet(threeWayDraft()),
			status: 'declared' as const
		};
		const registry = compileRegistrySharesFile(sheet);
		expect(registry.status).toBe('declared');
		expect(registry.totalUnits).toBe(1_000_000);
		expect(registry.totalIntegerShares).toBe(100);
		expect(registry.shares.reduce((sum, share) => sum + share.integerShare, 0)).toBe(100);
		expect(registry.shares.map((share) => share.creatorName).sort()).toEqual([
			'Aster',
			'Borealis',
			'Cyan'
		]);
	});

	it('emits a CSV whose integer column reconciles with the Registry file', () => {
		const sheet = {
			...computeDjMixSplitSheet(threeWayDraft()),
			status: 'declared' as const
		};
		const csv = compileSplitSheetCsv(sheet);
		const lines = csv.trimEnd().split('\r\n');
		expect(lines[0]).toBe(
			'status,creator_name,creator_did,roles,share_percent,weighted_seconds,track_indexes,registry_integer_share,note'
		);
		expect(lines).toHaveLength(1 + sheet.entries.length);
		const integerTotal = lines
			.slice(1)
			.map((line) => Number(line.split(',')[7]))
			.reduce((sum, value) => sum + value, 0);
		expect(integerTotal).toBe(100);
		expect(csv).toContain('declared,Aster,');
	});

	it('exports an unresolved sheet as an explicit refusal document, never zero allocations', () => {
		const value = draft();
		value.tracks[0].splits = [];
		value.tracks[1].splits = [];
		const bundle = compileDjMixDeliverables(value);
		expect(bundle.splitSheet.status).toBe('unresolved');
		const registry = compileRegistrySharesFile(bundle.splitSheet);
		expect(registry).toMatchObject({
			status: 'unresolved',
			shares: [],
			totalIntegerShares: 0,
			refusal: 'dj_sets_split_registry_unresolved'
		});
		const csv = compileSplitSheetCsv(bundle.splitSheet);
		expect(csv).toContain('unresolved,,,,,,,,Creative export only');
		expect(() => assertDeliverableSplitSheet(bundle.splitSheet)).toThrow(DjSetsSplitExportError);
	});

	it('refuses to deliver an unresolved split sheet before any network transport', async () => {
		const value = draft();
		value.tracks[0].splits = [];
		value.tracks[1].splits = [];
		const bundle = compileDjMixDeliverables(value);
		await expect(
			deliverDjSet({
				env: {
					SHOWRUNNER_BASE_URL: 'https://showrunner.test',
					SHOWRUNNER_SERVICE_TOKEN: 'token'
				},
				artifactPath: '/tmp/never-used.mp4',
				projectId: 'p',
				revision: 1,
				splitSheet: bundle.splitSheet
			})
		).rejects.toMatchObject({ code: 'dj_sets_split_registry_unresolved' });
	});
});

describe('DJ Sets delivery lane', () => {
	let root: string;
	let artifactPath: string;
	let artifactSha: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'dj-sets-delivery-'));
		artifactPath = join(root, 'master.mp4');
		const bytes = Buffer.from('rendered-master-fixture');
		writeFileSync(artifactPath, bytes);
		artifactSha = createHash('sha256').update(bytes).digest('hex');
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it('derives the same idempotency key for retries of the same artifact', () => {
		const a = djSetsUploadIdempotencyKey({
			projectId: 'p',
			revision: 3,
			artifactSha256: artifactSha
		});
		const b = djSetsUploadIdempotencyKey({
			projectId: 'p',
			revision: 3,
			artifactSha256: artifactSha
		});
		expect(a).toBe(b);
		expect(a).toBe(`dj-sets-upload:p:r3:${artifactSha.slice(0, 16)}`);
	});

	it('refuses loudly when the service credential is not provisioned', async () => {
		const bundle = compileDjMixDeliverables(threeWayDraft());
		await expect(
			deliverDjSet({
				env: {},
				artifactPath,
				artifactSha256: artifactSha,
				projectId: 'p',
				revision: 1,
				splitSheet: bundle.splitSheet
			})
		).rejects.toBeInstanceOf(DeliveryPortError);
		await expect(
			deliverDjSet({
				env: {},
				artifactPath,
				projectId: 'p',
				revision: 1,
				splitSheet: bundle.splitSheet
			})
		).rejects.toMatchObject({ code: 'showrunner_transfer_unconfigured' });
		expect(missingDeliveryEnv({})).toEqual([...DELIVERY_ENV_NAMES]);
	});

	it('refuses a mutated artifact against the rendered digest', async () => {
		const bundle = compileDjMixDeliverables(threeWayDraft());
		await expect(
			deliverDjSet({
				env: { SHOWRUNNER_BASE_URL: 'https://showrunner.test', SHOWRUNNER_SERVICE_TOKEN: 't' },
				artifactPath,
				artifactSha256: 'b'.repeat(64),
				projectId: 'p',
				revision: 1,
				splitSheet: bundle.splitSheet
			})
		).rejects.toMatchObject({ code: 'dj_sets_delivery_artifact_digest_mismatch' });
	});

	it('requests an idempotent upload ticket and carries the split sheet + Registry shares', async () => {
		const bundle = compileDjMixDeliverables(threeWayDraft());
		const port = {
			requestUpload: vi.fn(async (input: { idempotencyKey: string; sha256?: string }) => ({
				ticketId: 'ticket-1',
				idempotencyKey: input.idempotencyKey,
				targetUrl: 'https://uploads.test/ticket-1',
				draftDid: 'dj-sets:p:r1',
				expiresAt: '2030-01-01T00:00:00.000Z'
			})),
			poll: vi.fn(async () => ({
				id: 'rcpt-1',
				kind: 'upload' as const,
				idempotencyKey: 'k',
				status: 'done' as const,
				at: '2026-11-26T00:00:00.000Z'
			})),
			receipt: vi.fn(),
			submit: vi.fn(),
			downloadBatch: vi.fn()
		};
		const result = await deliverDjSet({
			env: {},
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			splitSheet: bundle.splitSheet,
			port,
			transferBytes: false
		});
		expect(port.requestUpload).toHaveBeenCalledWith(
			expect.objectContaining({
				idempotencyKey: `dj-sets-upload:p:r1:${artifactSha.slice(0, 16)}`,
				sha256: artifactSha,
				bytes: Buffer.byteLength('rendered-master-fixture')
			})
		);
		expect(result.upload.status).toBe('skipped');
		expect(result.registryShares.totalIntegerShares).toBe(100);
		expect(result.receipt?.status).toBe('done');
	});

	it('generates a verifiable DID binding and refuses split drift before the port', async () => {
		const bundle = compileDjMixDeliverables(threeWayDraft());
		const makePort = () => ({
			requestUpload: vi.fn(async (input: { idempotencyKey: string }) => ({
				ticketId: 'ticket-1',
				idempotencyKey: input.idempotencyKey,
				targetUrl: 'https://uploads.test/ticket-1',
				draftDid: 'dj-sets:p:r1',
				expiresAt: '2030-01-01T00:00:00.000Z'
			})),
			poll: vi.fn(async () => ({
				id: 'rcpt-1',
				kind: 'upload' as const,
				idempotencyKey: 'k',
				status: 'done' as const,
				at: '2026-11-26T00:00:00.000Z'
			})),
			receipt: vi.fn(),
			submit: vi.fn(),
			downloadBatch: vi.fn()
		});
		const port = makePort();
		const result = await deliverDjSet({
			env: {},
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			splitSheet: bundle.splitSheet,
			port,
			transferBytes: false
		});
		expect(result.didBinding.state).toBe('pending');
		expect(result.didBinding.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
		expect(port.requestUpload).toHaveBeenCalledTimes(1);

		const changed = {
			...bundle.splitSheet,
			entries: bundle.splitSheet.entries.map((entry, index) =>
				index === 0 ? { ...entry, creatorName: `${entry.creatorName} (renamed)` } : entry
			)
		};
		const secondPort = makePort();
		await expect(
			deliverDjSet({
				env: {},
				artifactPath,
				artifactSha256: artifactSha,
				projectId: 'p',
				revision: 1,
				splitSheet: changed,
				port: secondPort,
				transferBytes: false
			})
		).rejects.toMatchObject({
			refusals: [expect.objectContaining({ code: 'did_doc_split_mismatch' })]
		});
		expect(secondPort.requestUpload).not.toHaveBeenCalled();
	});
});

describe('DJ Sets finalize routes', () => {
	let root: string;
	let store: ReturnType<typeof createLocalSqliteControlPlaneStore>;
	let record: { projectId: string; revision: number; sha256: string };
	let artifactPath: string;
	let artifactSha: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'dj-sets-finalize-route-'));
		store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		const audioPath = join(root, 'recording.wav');
		writeFileSync(audioPath, 'fixture only');
		const draft = threeWayDraft();
		draft.audio.sources[0].filePath = audioPath;
		record = createDjMixDraftService(store, 'test', [root]).save({
			projectId: 'finalize-fixture',
			expectedRevision: 0,
			draft
		}).record;
		artifactPath = renderReceipt('master');
	});

	function renderReceipt(purpose: string, duration = 600, revision = record.revision) {
		const request = JSON.stringify({
			schema: 'aimvs-dj-mix-render-request/v2',
			verificationVersion: 3,
			purpose,
			durationSeconds: duration,
			plan: {
				mixId: 'fixture',
				durationSeconds: 600,
				sourceRevision: { ...record, revision },
				video: { fps: 30 }
			}
		});
		const requestSha256 = createHash('sha256').update(request).digest('hex');
		const dir = join(root, 'artifacts', 'dj-mixes', 'fixture-' + requestSha256.slice(0, 16));
		mkdirSync(dir, { recursive: true });
		const path = join(dir, 'output.mp4');
		const bytes = Buffer.from('rendered-master-fixture');
		writeFileSync(path, bytes);
		artifactSha = createHash('sha256').update(bytes).digest('hex');
		writeFileSync(join(dir, 'render-request.json'), request);
		writeFileSync(join(dir, 'artifact-evidence.json'), JSON.stringify({
			requestSha256, byteLength: bytes.length, sha256: artifactSha, durationSeconds: duration
		}));
		return path;
	}
	afterEach(() => {
		store.close();
		rmSync(root, { recursive: true, force: true });
		vi.unstubAllGlobals();
	});

	function event(
		path: string,
		body: Record<string, unknown> = {},
		config: Record<string, string> = {}
	) {
		const url = new URL(`http://127.0.0.1${path}`);
		return {
			url,
			request: new Request(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: record.projectId,
					expectedRevision: record.revision,
					expectedSha256: record.sha256,
					...body
				})
			}),
			platform: {
				env: {
					MEDIA_STUDIO_RUNTIME: 'local',
					MEDIA_STUDIO_ARTIFACT_ROOT: join(root, 'artifacts'),
					...config
				}
			},
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator' },
				tenantRef: 'test',
				platformServices: { localControlPlane: store }
			}
		} as never;
	}

	it('exports JSON, CSV and Registry integer shares from the saved draft', async () => {
		const response = await splitSheetPOST(event('/api/local/dj-mix/split-sheet'));
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.splitSheet.status).toBe('declared');
		expect(body.csv).toContain('declared,');
		expect(body.registryShares.totalIntegerShares).toBe(100);
	});

	it.each(['proof', 'renamed', 'full-proof', 'proxy', 'stale', 'short-master', 'no-digest'])(
		'refuses %s before DID binding, upload or submission',
		async (kind) => {
			const fetch = vi.fn();
			vi.stubGlobal('fetch', fetch);
			const selected = kind === 'renamed' ? join(root, 'artifacts', 'renamed.mp4')
				: kind === 'proof' ? renderReceipt('proof', 120)
				: kind === 'full-proof' ? renderReceipt('proof')
				: kind === 'proxy' ? renderReceipt('proxy')
				: kind === 'stale' ? renderReceipt('master', 600, record.revision + 1)
				: kind === 'short-master' ? renderReceipt('master', 120)
				: artifactPath;
			if (kind === 'renamed') copyFileSync(renderReceipt('proof', 120), selected);
			for (const [action, handler] of [['deliver', deliverPOST], ['submit', submitPOST]] as const) {
				const response = await handler(event('/api/local/dj-mix/' + action, {
					artifactPath: selected,
					artifactSha256: kind === 'no-digest' ? undefined : artifactSha,
					playlistId: 'playlist-1'
				}));
				expect(response.status).toBe(409);
				expect((await response.json()).error).toBe('dj_sets_full_render_required');
			}
			expect(fetch).not.toHaveBeenCalled();
			expect(existsSync(videoDidBindingRecordPath(join(root, 'artifacts'), artifactSha))).toBe(false);
		}
	);

	it('refuses delivery loudly with the exact missing Showrunner environment', async () => {
		const response = await deliverPOST(
			event('/api/local/dj-mix/deliver', { artifactPath, artifactSha256: artifactSha })
		);
		expect(response.status).toBe(503);
		const body = await response.json();
		expect(body.error).toBe('showrunner_transfer_unconfigured');
		expect(body.missingEnv).toEqual(['SHOWRUNNER_BASE_URL', 'SHOWRUNNER_SERVICE_TOKEN']);
	});

	it('refuses an artifact outside the configured artifact root', async () => {
		const response = await deliverPOST(
			event('/api/local/dj-mix/deliver', { artifactPath: '/etc/passwd' })
		);
		expect(response.status).toBe(400);
		expect((await response.json()).error).toBe('dj_sets_delivery_path_refused');
	});

	it('delivers and submits with the same fee-bearing split sheet', async () => {
		const seen: Array<{ url: string; method: string; idempotencyKey: string | null }> = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				const method = init?.method ?? 'GET';
				const headers = new Headers(init?.headers);
				seen.push({ url, method, idempotencyKey: headers.get('idempotency-key') });
				if (url.endsWith('/api/showrunner-delivery/uploads')) {
					return new Response(
						JSON.stringify({
							ticketId: 'ticket-1',
							idempotencyKey: headers.get('idempotency-key'),
							targetUrl: 'https://uploads.test/ticket-1',
							draftDid: `dj-sets:${record.projectId}:r${record.revision}`,
							expiresAt: '2030-01-01T00:00:00.000Z'
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (method === 'PUT') return new Response('', { status: 200 });
				return new Response(
					JSON.stringify({
						id: 'rcpt-1',
						kind: 'upload',
						idempotencyKey:
							new URL(url).searchParams.get('idempotencyKey') ?? headers.get('idempotency-key'),
						status: 'done',
						artifactSha256: artifactSha,
						bytes: Buffer.byteLength('rendered-master-fixture'),
						at: '2026-11-26T00:00:00.000Z'
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			})
		);
		const response = await deliverPOST(
			event(
				'/api/local/dj-mix/deliver',
				{
					artifactPath,
					artifactSha256: artifactSha,
					showrunnerFeePercent: 10,
					showrunnerPlaylistId: 'playlist-1'
				},
				{
					SHOWRUNNER_BASE_URL: 'https://showrunner.test',
					SHOWRUNNER_SERVICE_TOKEN: 'service-token'
				}
			)
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.delivery.upload).toEqual({ status: 'uploaded', httpStatus: 200 });
		expect(body.delivery.receipt.status).toBe('done');
		expect(body.delivery.registryShares.totalIntegerShares).toBe(100);
		expect(seen.map((call) => call.method)).toEqual(['POST', 'GET', 'PUT', 'GET']);
		expect(seen[0].idempotencyKey).toBe(body.delivery.idempotencyKey);
		const submit = await submitPOST(
			event(
				'/api/local/dj-mix/submit',
				{
					artifactPath,
					artifactSha256: artifactSha,
					playlistId: 'playlist-1',
					showrunnerFeePercent: 10
				},
				{
					SHOWRUNNER_BASE_URL: 'https://showrunner.test',
					SHOWRUNNER_SERVICE_TOKEN: 'service-token'
				}
			)
		);
		expect(submit.status).toBe(200);
		expect((await submit.json()).idempotencyKey).toBe(body.delivery.idempotencyKey);
	});

	it('looks up a durable receipt by idempotency key', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							id: 'rcpt-9',
							kind: 'upload',
							idempotencyKey: 'dj-sets-upload:p:r1:abc',
							status: 'done',
							at: '2026-11-26T00:00:00.000Z'
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					)
			)
		);
		const url = new URL(
			'http://127.0.0.1/api/local/dj-mix/deliver?idempotencyKey=dj-sets-upload:p:r1:abc'
		);
		const response = await deliverGET({
			url,
			request: new Request(url),
			platform: {
				env: {
					MEDIA_STUDIO_RUNTIME: 'local',
					SHOWRUNNER_BASE_URL: 'https://showrunner.test',
					SHOWRUNNER_SERVICE_TOKEN: 'service-token'
				}
			},
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator' },
				tenantRef: 'test',
				platformServices: { localControlPlane: store }
			}
		} as never);
		expect(response.status).toBe(200);
		expect((await response.json()).receipt.id).toBe('rcpt-9');
	});
});
