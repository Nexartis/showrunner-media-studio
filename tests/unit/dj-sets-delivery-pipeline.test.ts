// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixDeliverables } from '../../src/lib/dj-mix/deliverables.ts';
import { ricDiskSource } from '../../src/lib/server/ric-disk-source.ts';
import {
	DELIVERY_ENV_NAMES,
	DeliveryPortError,
	createDeliveryPort,
	createFakeDeliveryPort
} from '../../src/lib/server/showrunner-delivery/port.ts';
import {
	deliverDjSet,
	missingDeliveryEnv,
	submitDjSetToBroadcaster,
	transferDeliverySource
} from '../../src/lib/server/showrunner-delivery/dj-sets-delivery.ts';

function draft() {
	const value = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Pipeline fixture',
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
	value.tracks[0].splits = [{ creatorName: 'Aster', role: 'artist', sharePercent: 100 }];
	value.tracks[1].splits = [
		{ creatorName: 'Aster', role: 'producer', sharePercent: 33.3333 },
		{ creatorName: 'Borealis', role: 'artist', sharePercent: 33.3333 },
		{ creatorName: 'Cyan', role: 'vocalist', sharePercent: 33.3334 }
	];
	return value;
}

describe('DJ Sets upload → encode → submit receipt contract (fake transport)', () => {
	let root: string;
	let artifactPath: string;
	let artifactSha: string;
	let state: 'ticketed' | 'encoding' | 'ready' | 'submitted';
	let deliveryKey: string;

	const calls: Array<{ method: string; url: string; idempotencyKey: string | null }> = [];

	function receiptBody(overrides: Record<string, unknown> = {}) {
		return {
			id: 'rcpt-1',
			kind: 'upload',
			idempotencyKey: deliveryKey,
			status: state === 'submitted' ? 'done' : 'pending',
			artifactSha256: artifactSha,
			bytes: Buffer.byteLength('pipeline-master-fixture'),
			at: '2026-11-26T00:00:00.000Z',
			stage: state === 'ready' ? 'encode_ready' : state,
			encode: {
				jobId: 'job-1',
				status: state === 'ready' || state === 'submitted' ? 'ready' : 'processing',
				percent: state === 'ready' || state === 'submitted' ? 100 : 42,
				stage: state === 'ready' || state === 'submitted' ? 'complete' : 'transcode'
			},
			splitSheet: { finalized: true, status: 'declared', signature: 'sig-1' },
			submission:
				state === 'submitted'
					? {
							status: 'submitted',
							broadcastDid: 'did:webvh:test:broadcast:1',
							channelId: 'channel-test',
							at: '2026-11-26T00:05:00.000Z'
						}
					: { status: 'not_requested' },
			...overrides
		};
	}

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'dj-sets-pipeline-'));
		artifactPath = join(root, 'master.mp4');
		const bytes = Buffer.from('pipeline-master-fixture');
		writeFileSync(artifactPath, bytes);
		artifactSha = createHash('sha256').update(bytes).digest('hex');
		state = 'ticketed';
		deliveryKey = '';
		calls.length = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				const method = init?.method ?? 'GET';
				const headers = new Headers(init?.headers);
				calls.push({ method, url, idempotencyKey: headers.get('idempotency-key') });
				if (method !== 'PUT') expect(headers.get('authorization')).toBe('Bearer service-token');
				if (url.endsWith('/api/showrunner-delivery/uploads')) {
					const body = JSON.parse(String(init?.body)) as {
						idempotencyKey: string;
						playlistId?: string;
						sha256?: string;
						splitSheet?: { status?: string };
						splitSheetSignature?: string;
					};
					deliveryKey = body.idempotencyKey;
					expect(body.idempotencyKey).toMatch(/^dj-sets-upload:/);
					expect(body.playlistId).toBe('playlist-1');
					expect(body.sha256).toBe(artifactSha);
					expect(body.splitSheet?.status).toBe('declared');
					expect(typeof body.splitSheetSignature).toBe('string');
					expect(body.splitSheetSignature?.length).toBeGreaterThan(20);
					return new Response(
						JSON.stringify({
							ticketId: 'ticket-1',
							idempotencyKey: body.idempotencyKey,
							targetUrl: 'https://uploads.test/ticket-1',
							draftDid: 'dj-sets:p:r1',
							expiresAt: '2030-01-01T00:00:00.000Z',
							uploadToken: 'upload-token-1'
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (method === 'PUT') {
					state = 'encoding';
					expect(url).toBe('https://uploads.test/ticket-1');
					expect(headers.get('x-upload-token')).toBe('upload-token-1');
					expect(headers.get('authorization')).toBeNull();
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				if (url.endsWith('/api/showrunner-delivery/submit')) {
					const body = JSON.parse(String(init?.body)) as {
						idempotencyKey: string;
						playlistId: string;
						channelId?: string;
					};
					expect(body.playlistId).toBe('playlist-1');
					expect(body.channelId).toBe('channel-test');
					deliveryKey = body.idempotencyKey;
					expect(body.idempotencyKey).toMatch(/^dj-sets-upload:/);
					state = 'submitted';
				}
				return new Response(JSON.stringify(receiptBody()), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			})
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		rmSync(root, { recursive: true, force: true });
	});

	it('carries one idempotency key across upload, encode polling and broadcaster submit', async () => {
		const bundle = compileDjMixDeliverables(draft());
		const env = {
			SHOWRUNNER_BASE_URL: 'https://showrunner.test',
			SHOWRUNNER_SERVICE_TOKEN: 'service-token'
		};
		const delivered = await deliverDjSet({
			env,
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			playlistId: 'playlist-1',
			splitSheet: bundle.splitSheet
		});
		expect(delivered.upload).toEqual({ status: 'uploaded', httpStatus: 200 });
		expect(delivered.receipt?.stage).toBe('encoding');
		expect(delivered.receipt?.encode?.percent).toBe(42);
		expect(delivered.receipt?.splitSheet).toMatchObject({
			finalized: true,
			status: 'declared',
			signature: 'sig-1'
		});

		state = 'ready';
		const port = createDeliveryPort({ env });
		const ready = await port.poll({ idempotencyKey: delivered.idempotencyKey });
		expect(ready.stage).toBe('encode_ready');
		expect(ready.status).toBe('pending');

		const submitted = await submitDjSetToBroadcaster({
			env,
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			playlistId: 'playlist-1',
			channelId: 'channel-test',
			splitSheet: bundle.splitSheet
		});
		expect(submitted.idempotencyKey).toBe(delivered.idempotencyKey);
		expect(submitted.receipt.stage).toBe('submitted');
		expect(submitted.receipt.status).toBe('done');
		expect(submitted.receipt.submission).toMatchObject({
			status: 'submitted',
			broadcastDid: 'did:webvh:test:broadcast:1',
			channelId: 'channel-test'
		});
		expect(calls.map((call) => call.method)).toEqual(['POST', 'GET', 'PUT', 'GET', 'GET', 'POST']);
		const posted = calls.filter((call) => call.method === 'POST');
		expect(posted).toHaveLength(2);
		expect(posted[0].idempotencyKey).toBe(posted[1].idempotencyKey);
		expect(calls.find((call) => call.method === 'PUT')?.idempotencyKey).toBeNull();
	});

	it.each([false, true])('authenticates receiver-origin byte uploads with multipart=%s', async (multipart) => {
		const previousFetch = globalThis.fetch;
		const put = vi.fn();
		vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (init?.method === 'PUT') {
				put();
				expect(new URL(url).origin).toBe('https://showrunner.test');
				const headers = new Headers(init.headers);
				expect(headers.get('authorization')).toBe('Bearer service-token');
				expect(headers.get('x-upload-token')).toBe('upload-token-1');
				expect(init.redirect).toBe('error');
				state = 'encoding';
				return new Response('{}', { status: 200 });
			}
			const response = await previousFetch(input, init);
			if (url.endsWith('/api/showrunner-delivery/uploads')) {
				const ticket = await response.json();
				return new Response(JSON.stringify({
					...ticket, targetUrl: 'https://showrunner.test/api/showrunner-delivery/uploads/ticket-1',
					...(multipart ? { uploadPlan: {
						strategy: 'multipart', partSize: 5, partCount: Math.ceil(Buffer.byteLength('pipeline-master-fixture') / 5)
					} } : {})
				}), { status: 200, headers: { 'content-type': 'application/json' } });
			}
			return response;
		}));
		const result = await deliverDjSet({
			env: { SHOWRUNNER_BASE_URL: 'https://showrunner.test', SHOWRUNNER_SERVICE_TOKEN: 'service-token' },
			artifactPath, artifactSha256: artifactSha, projectId: 'p', revision: 1, playlistId: 'playlist-1',
			splitSheet: compileDjMixDeliverables(draft()).splitSheet
		});
		expect(result.upload.status).toBe('uploaded');
		expect(put).toHaveBeenCalledTimes(multipart ? Math.ceil(Buffer.byteLength('pipeline-master-fixture') / 5) : 1);
	});

	it('stops remaining multipart PUTs when a retry returns exact durable custody', async () => {
		const previousFetch = globalThis.fetch;
		const put = vi.fn();
		vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (init?.method === 'PUT') {
				put();
				state = 'encoding';
				return new Response(JSON.stringify(receiptBody({ stage: 'encode_queued' })), {
					status: 200, headers: { 'content-type': 'application/json' }
				});
			}
			const response = await previousFetch(input, init);
			if (url.endsWith('/api/showrunner-delivery/uploads')) {
				const ticket = await response.json();
				return new Response(JSON.stringify({
					...ticket, uploadPlan: {
						strategy: 'multipart', partSize: 5, partCount: Math.ceil(Buffer.byteLength('pipeline-master-fixture') / 5)
					}
				}), { status: 200, headers: { 'content-type': 'application/json' } });
			}
			return response;
		}));
		const result = await deliverDjSet({
			env: { SHOWRUNNER_BASE_URL: 'https://showrunner.test', SHOWRUNNER_SERVICE_TOKEN: 'service-token' },
			artifactPath, artifactSha256: artifactSha, projectId: 'p', revision: 1, playlistId: 'playlist-1',
			splitSheet: compileDjMixDeliverables(draft()).splitSheet
		});
		expect(put).toHaveBeenCalledTimes(1);
		expect(result.receipt?.stage).toBe('encoding');
	});

	it('chunks a large master into sha-verified multipart parts', async () => {
		const bytes = Buffer.from('0123456789abcdef');
		writeFileSync(artifactPath, bytes);
		const artifactDigest = createHash('sha256').update(bytes).digest('hex');
		const puts: Array<{ part: string | null; partSha: string | null; token: string | null }> = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				const method = init?.method ?? 'GET';
				const headers = new Headers(init?.headers);
				if (url.endsWith('/api/showrunner-delivery/uploads')) {
					const request = JSON.parse(String(init?.body)) as { idempotencyKey: string };
					deliveryKey = request.idempotencyKey;
					return new Response(
						JSON.stringify({
							ticketId: 'ticket-large',
							idempotencyKey: request.idempotencyKey,
							targetUrl: 'https://uploads.test/ticket-large',
							draftDid: 'dj-sets:p:r1',
							expiresAt: '2030-01-01T00:00:00.000Z',
							uploadToken: 'cap-token',
							uploadPlan: { strategy: 'multipart', partSize: 5, partCount: 4 }
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (method === 'PUT') {
					puts.push({
						part: new URL(url).searchParams.get('part'),
						partSha: headers.get('x-part-sha256'),
						token: headers.get('x-upload-token')
					});
					return new Response('{}', {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						id: 'rcpt-large',
						kind: 'upload',
						idempotencyKey: deliveryKey,
						status: 'pending',
						at: '2026-11-26T00:00:00.000Z',
						stage: puts.length ? 'encoding' : 'ticketed',
						...(puts.length ? { artifactSha256: artifactDigest, bytes: bytes.length } : {})
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			})
		);
		const bundle = compileDjMixDeliverables(draft());
		const result = await deliverDjSet({
			env: {
				SHOWRUNNER_BASE_URL: 'https://showrunner.test',
				SHOWRUNNER_SERVICE_TOKEN: 'service-token'
			},
			artifactPath,
			artifactSha256: artifactDigest,
			projectId: 'p',
			revision: 1,
			playlistId: 'playlist-1',
			splitSheet: bundle.splitSheet
		});
		expect(result.upload).toEqual({ status: 'uploaded', httpStatus: 200 });
		expect(puts.map((put) => put.part)).toEqual(['1', '2', '3', '4']);
		expect(puts.every((put) => put.token === 'cap-token')).toBe(true);
		const expectedPartHashes = [
			bytes.subarray(0, 5),
			bytes.subarray(5, 10),
			bytes.subarray(10, 15),
			bytes.subarray(15)
		];
		expect(puts.map((put) => put.partSha)).toEqual(
			expectedPartHashes.map((part) => createHash('sha256').update(part).digest('hex'))
		);
	});

	it('skips bytes for a matching master already queued for encoding', async () => {
		state = 'encoding';
		const result = await deliverDjSet({
			env: {
				SHOWRUNNER_BASE_URL: 'https://showrunner.test',
				SHOWRUNNER_SERVICE_TOKEN: 'service-token'
			},
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			playlistId: 'playlist-1',
			splitSheet: compileDjMixDeliverables(draft()).splitSheet
		});
		expect(result.upload.status).toBe('skipped');
		expect(calls.map((call) => call.method)).toEqual(['POST', 'GET']);
	});

	it('refuses a wrong-artifact receipt before transferring bytes', async () => {
		const port = createFakeDeliveryPort();
		port.poll = vi.fn(async () => ({
			id: 'wrong',
			kind: 'upload' as const,
			idempotencyKey: 'key',
			status: 'pending' as const,
			artifactSha256: 'f'.repeat(64),
			bytes: 1,
			stage: 'encoding' as const,
			at: '2026-11-26T00:00:00.000Z'
		}));
		await expect(
			deliverDjSet({
				env: {},
				artifactPath,
				projectId: 'p',
				revision: 1,
				splitSheet: compileDjMixDeliverables(draft()).splitSheet,
				port
			})
		).rejects.toMatchObject({ code: 'showrunner_transfer_invalid_response' });
		expect(calls).toHaveLength(0);
	});

	it.each(['digest', 'bytes', 'missing'] as const)('refuses a post-upload receipt with %s identity drift', async (drift) => {
		const port = createFakeDeliveryPort();
		const options = {
			env: {}, artifactPath, artifactSha256: artifactSha, projectId: 'p', revision: 1,
			splitSheet: compileDjMixDeliverables(draft()).splitSheet, port
		};
		let reads = 0;
		port.poll = vi.fn(async () => {
			reads += 1;
			return {
				id: 'receipt', kind: 'upload' as const, idempotencyKey: 'key',
				status: 'pending' as const, at: '2026-11-26T00:00:00.000Z',
				...(reads === 1 ? {} : {
					artifactSha256: drift === 'digest' ? 'f'.repeat(64) : drift === 'missing' ? undefined : artifactSha,
					bytes: drift === 'bytes' ? 1 : Buffer.byteLength('pipeline-master-fixture')
				})
			};
		});
		vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
		await expect(deliverDjSet(options)).rejects.toMatchObject({ code: 'showrunner_transfer_invalid_response' });
		expect(port.poll).toHaveBeenCalledTimes(2);
	});

	it.each(['digest', 'bytes', 'channel'] as const)('refuses a submitted receipt with %s identity drift', async (drift) => {
		const port = createFakeDeliveryPort();
		const options = {
			env: {}, artifactPath, artifactSha256: artifactSha, projectId: 'p', revision: 1,
			playlistId: 'playlist-1', channelId: 'channel-test',
			splitSheet: compileDjMixDeliverables(draft()).splitSheet, port
		};
		port.submit = vi.fn(async (request) => ({
			id: 'receipt', kind: 'upload' as const, idempotencyKey: request.idempotencyKey,
			status: 'done' as const, stage: 'submitted' as const, at: '2026-11-26T00:00:00.000Z',
			artifactSha256: drift === 'digest' ? 'f'.repeat(64) : artifactSha,
			bytes: drift === 'bytes' ? 1 : Buffer.byteLength('pipeline-master-fixture'),
			submission: { status: 'submitted' as const, channelId: drift === 'channel' ? 'other-channel' : 'channel-test' }
		}));
		await expect(submitDjSetToBroadcaster(options)).rejects.toMatchObject({ code: 'showrunner_transfer_invalid_response' });
	});

	it('rejects incomplete multipart coverage before sending bytes', async () => {
		const port = createFakeDeliveryPort();
		const requestUpload = port.requestUpload.bind(port);
		port.requestUpload = async (input) => ({
			...(await requestUpload(input)),
			uploadPlan: { strategy: 'multipart', partSize: 5, partCount: 1 }
		});
		await expect(
			deliverDjSet({
				env: {},
				artifactPath,
				projectId: 'p',
				revision: 1,
				splitSheet: compileDjMixDeliverables(draft()).splitSheet,
				port
			})
		).rejects.toMatchObject({ code: 'dj_sets_delivery_upload_failed' });
		expect(calls).toHaveLength(0);
	});

	it('refuses a same-size master replacement between ticket and byte transfer', async () => {
		const port = createFakeDeliveryPort();
		const requestUpload = port.requestUpload.bind(port);
		port.requestUpload = async (input) => {
			const ticket = await requestUpload(input);
			writeFileSync(artifactPath, 'x'.repeat(Buffer.byteLength('pipeline-master-fixture')));
			return ticket;
		};
		await expect(
			deliverDjSet({
				env: {},
				artifactPath,
				projectId: 'p',
				revision: 1,
				splitSheet: compileDjMixDeliverables(draft()).splitSheet,
				port
			})
		).rejects.toMatchObject({ code: 'dj_sets_delivery_artifact_digest_mismatch' });
		expect(calls).toHaveLength(0);
	});

	it('refuses submit loudly when the service credential is absent', async () => {
		const bundle = compileDjMixDeliverables(draft());
		await expect(
			submitDjSetToBroadcaster({
				env: {},
				artifactPath,
				projectId: 'p',
				revision: 1,
				playlistId: 'playlist-1',
				splitSheet: bundle.splitSheet
			})
		).rejects.toMatchObject({ code: 'showrunner_transfer_unconfigured' });
		expect(missingDeliveryEnv({})).toEqual([...DELIVERY_ENV_NAMES]);
	});

	it('keeps the fake port submit idempotent by contract', async () => {
		const fake = createFakeDeliveryPort();
		await fake.requestUpload({
			idempotencyKey: 'dj-sets-upload:p:r1:abc',
			draftDid: 'dj-sets:p:r1',
			sha256: artifactSha,
			bytes: 10,
			playlistId: 'playlist-1'
		});
		const first = await fake.submit({
			idempotencyKey: 'dj-sets-upload:p:r1:abc',
			playlistId: 'playlist-1',
			channelId: 'channel-test'
		});
		const second = await fake.submit({
			idempotencyKey: 'dj-sets-upload:p:r1:abc',
			playlistId: 'playlist-1',
			channelId: 'channel-test'
		});
		expect(first.stage).toBe('submitted');
		expect(first.submission?.status).toBe('submitted');
		expect(second).toEqual(first);
		expect(fake.calls.map((call) => call.method)).toEqual(['requestUpload', 'submit', 'submit']);
		await expect(
			createFakeDeliveryPort().submit({ idempotencyKey: 'absent', playlistId: 'playlist-1' })
		).rejects.toBeInstanceOf(DeliveryPortError);
	});

	it('streams exact bytes and content-length on single-PUT delivery without openAsBlob', async () => {
		const expectedBytes = Buffer.from('pipeline-master-fixture');
		let receivedBytes: Buffer | undefined;
		let receivedContentLength: string | null = null;
		let bodyWasStream = false;
		const previousFetch = globalThis.fetch;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				if (init?.method === 'PUT') {
					bodyWasStream = init.body instanceof ReadableStream;
					receivedContentLength = new Headers(init.headers).get('content-length');
					receivedBytes = Buffer.from(await new Response(init.body).arrayBuffer());
					state = 'encoding';
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return previousFetch(input, init);
			})
		);

		const result = await deliverDjSet({
			env: {
				SHOWRUNNER_BASE_URL: 'https://showrunner.test',
				SHOWRUNNER_SERVICE_TOKEN: 'service-token'
			},
			artifactPath,
			artifactSha256: artifactSha,
			projectId: 'p',
			revision: 1,
			playlistId: 'playlist-1',
			splitSheet: compileDjMixDeliverables(draft()).splitSheet
		});

		expect(result.upload).toEqual({ status: 'uploaded', httpStatus: 200 });
		expect(bodyWasStream).toBe(true);
		expect(receivedContentLength).toBe(String(expectedBytes.byteLength));
		expect(receivedBytes).toEqual(expectedBytes);
	});

	it('refuses a disk mutation between multipart parts via positional source checks', async () => {
		const bytes = Buffer.from('0123456789abcdef');
		writeFileSync(artifactPath, bytes);
		const artifactDigest = createHash('sha256').update(bytes).digest('hex');
		let puts = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.endsWith('/api/showrunner-delivery/uploads')) {
					const req = JSON.parse(String(init?.body)) as { idempotencyKey: string };
					deliveryKey = req.idempotencyKey;
					return new Response(
						JSON.stringify({
							ticketId: 'ticket-mutate',
							idempotencyKey: req.idempotencyKey,
							targetUrl: 'https://uploads.test/ticket-mutate',
							draftDid: 'dj-sets:p:r1',
							expiresAt: '2030-01-01T00:00:00.000Z',
							uploadToken: 'cap-token',
							uploadPlan: { strategy: 'multipart', partSize: 8, partCount: 2 }
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (init?.method === 'PUT') {
					puts += 1;
					writeFileSync(artifactPath, Buffer.from('fedcba9876543210'));
					return new Response('{}', {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						id: 'rcpt-mutate',
						kind: 'upload',
						idempotencyKey: deliveryKey,
						status: 'pending',
						at: '2026-11-26T00:00:00.000Z',
						stage: 'ticketed'
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			})
		);

		await expect(
			deliverDjSet({
				env: {
					SHOWRUNNER_BASE_URL: 'https://showrunner.test',
					SHOWRUNNER_SERVICE_TOKEN: 'service-token'
				},
				artifactPath,
				artifactSha256: artifactDigest,
				projectId: 'p',
				revision: 1,
				playlistId: 'playlist-1',
				splitSheet: compileDjMixDeliverables(draft()).splitSheet
			})
		).rejects.toMatchObject({ code: 'dj_sets_delivery_artifact_digest_mismatch' });
		expect(puts).toBe(1);
	});

	it('refuses a symlink swap between multipart parts fail-closed', async () => {
		const bytes = Buffer.from('0123456789abcdef');
		const decoyPath = join(root, 'decoy.mp4');
		writeFileSync(artifactPath, bytes);
		writeFileSync(decoyPath, Buffer.from('fedcba9876543210'));
		const artifactDigest = createHash('sha256').update(bytes).digest('hex');
		let puts = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.endsWith('/api/showrunner-delivery/uploads')) {
					const req = JSON.parse(String(init?.body)) as { idempotencyKey: string };
					deliveryKey = req.idempotencyKey;
					return new Response(
						JSON.stringify({
							ticketId: 'ticket-symlink-swap',
							idempotencyKey: req.idempotencyKey,
							targetUrl: 'https://uploads.test/ticket-symlink-swap',
							draftDid: 'dj-sets:p:r1',
							expiresAt: '2030-01-01T00:00:00.000Z',
							uploadToken: 'cap-token',
							uploadPlan: { strategy: 'multipart', partSize: 8, partCount: 2 }
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (init?.method === 'PUT') {
					puts += 1;
					unlinkSync(artifactPath);
					symlinkSync(decoyPath, artifactPath);
					return new Response('{}', {
						status: 200,
						headers: { 'content-type': 'application/json' }
					});
				}
				return new Response(
					JSON.stringify({
						id: 'rcpt-symlink-swap',
						kind: 'upload',
						idempotencyKey: deliveryKey,
						status: 'pending',
						at: '2026-11-26T00:00:00.000Z',
						stage: 'ticketed'
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			})
		);

		await expect(
			deliverDjSet({
				env: {
					SHOWRUNNER_BASE_URL: 'https://showrunner.test',
					SHOWRUNNER_SERVICE_TOKEN: 'service-token'
				},
				artifactPath,
				artifactSha256: artifactDigest,
				projectId: 'p',
				revision: 1,
				playlistId: 'playlist-1',
				splitSheet: compileDjMixDeliverables(draft()).splitSheet
			})
		).rejects.toMatchObject({ code: 'dj_sets_delivery_artifact_digest_mismatch' });
		expect(puts).toBe(1);
	});

	it(
		'handles real sparse artifacts above 4 GiB without 32-bit size truncation',
		async () => {
			const sparsePath = join(root, 'wheel-over-4gib.mp4');
			const markerOffset = 2 ** 32 + 16;
			const marker = Buffer.from('dj-sets-wheel-tail-past-4gib-boundary-marker-ok!');
			const handle = await open(sparsePath, 'w');
			try {
				await handle.write(marker, 0, marker.length, markerOffset);
			} finally {
				await handle.close();
			}

			const expectedSize = markerOffset + marker.length;
			const source = ricDiskSource(sparsePath, 'wheel-over-4gib.mp4', 'video/mp4');
			expect(source.size).toBe(expectedSize);
			expect(Buffer.from(await source.slice(markerOffset, expectedSize).arrayBuffer())).toEqual(
				marker
			);

			const artifact = { path: sparsePath, sha256: 'c'.repeat(64), bytes: expectedSize };
			const baseTicket = {
				ticketId: 'ticket-over-4gib',
				idempotencyKey: 'dj-sets-upload:p:r1:cccccccccccccccc',
				targetUrl: 'https://uploads.test/ticket-over-4gib',
				draftDid: 'dj-sets:p:r1',
				expiresAt: '2030-01-01T00:00:00.000Z',
				uploadToken: 'cap-token'
			};

			// A 32-bit truncated plan (partCount=1 for 4 GiB + 64 bytes) must fail closed.
			const truncatedFetch = vi.fn<typeof fetch>();
			await expect(
				transferDeliverySource(
					truncatedFetch,
					{
						...baseTicket,
						uploadPlan: { strategy: 'multipart', partSize: 64 * 1024 * 1024, partCount: 1 }
					},
					artifact,
					source,
					{}
				)
			).rejects.toMatchObject({ code: 'dj_sets_delivery_upload_failed' });
			expect(truncatedFetch).not.toHaveBeenCalled();

			// Full 64-bit multipart plan (65 x 64 MiB parts) uploads the exact tail part past 4 GiB.
			const partSize = 64 * 1024 * 1024;
			const expectedPartCount = Math.ceil(expectedSize / partSize);
			expect(expectedPartCount).toBe(65);

			const partRecords: Array<{ part: string | null; sha: string | null; bytes: number }> = [];
			let lastPartBody: Buffer | undefined;
			const multipartFetch = vi.fn<typeof fetch>(async (input, init) => {
				const url = new URL(
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
				);
				const part = url.searchParams.get('part');
				const headers = new Headers(init?.headers);
				const blob = init?.body as Blob;
				partRecords.push({ part, sha: headers.get('x-part-sha256'), bytes: blob.size });
				if (part === String(expectedPartCount)) {
					lastPartBody = Buffer.from(await blob.arrayBuffer());
				}
				return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
			});

			const status = await transferDeliverySource(
				multipartFetch,
				{
					...baseTicket,
					uploadPlan: { strategy: 'multipart', partSize, partCount: expectedPartCount }
				},
				artifact,
				source,
				{}
			);
			expect(status).toBe(200);
			expect(partRecords).toHaveLength(expectedPartCount);
			expect(partRecords.reduce((sum, entry) => sum + entry.bytes, 0)).toBe(expectedSize);
			expect(lastPartBody?.subarray(16)).toEqual(marker);
			expect(partRecords[expectedPartCount - 1]?.sha).toBe(
				createHash('sha256')
					.update(Buffer.concat([Buffer.alloc(16), marker]))
					.digest('hex')
			);

			// Single-PUT declares the exact 64-bit Content-Length without truncating to 32 bits.
			let declaredSingleLength: string | null = null;
			const singlePutFetch = vi.fn<typeof fetch>(async (_input, init) => {
				declaredSingleLength = new Headers(init?.headers).get('content-length');
				expect(init?.body).toBeInstanceOf(ReadableStream);
				await (init?.body as ReadableStream).cancel();
				return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
			});
			await expect(
				transferDeliverySource(singlePutFetch, baseTicket, artifact, source, {})
			).resolves.toBe(200);
			expect(declaredSingleLength).toBe(String(expectedSize));
		},
		30_000
	);
});
