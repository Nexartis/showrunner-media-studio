import { afterEach, describe, expect, it } from 'vitest';

import {
	MAX_LOCAL_IMPORT_BYTES,
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	assertDeclaredContentLength,
	readBoundedBytes
} from '$lib/server/local-request-guard';
import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { MAX_REFERENCE_IMAGE_BYTES } from '$lib/server/reference-image';
import { POST as importProject } from '../../src/routes/api/local/projects/import/+server';
import { POST as postChat } from '../../src/routes/api/agent/chat/+server';
import { POST as uploadReference } from '../../src/routes/api/projects/[projectId]/references/+server';

const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) if (store.database.open) store.close();
});

function readerFrom(chunks: Uint8Array[]) {
	let index = 0;
	return {
		async read() {
			const value = chunks[index++];
			return value ? { done: false, value } : { done: true, value: undefined };
		},
		async cancel() {
			index = chunks.length;
		},
		releaseLock() {}
	};
}

describe('bounded local request bodies', () => {
	it('refuses a declared length over the import cap without reading', async () => {
		const request = {
			headers: new Headers({ 'content-length': String(MAX_LOCAL_IMPORT_BYTES + 1) }),
			body: null
		} as unknown as Request;
		expect(() => assertDeclaredContentLength(request, MAX_LOCAL_IMPORT_BYTES)).toThrowError(
			RequestBodyError
		);
		await expect(readBoundedBytes(request, MAX_LOCAL_IMPORT_BYTES)).rejects.toMatchObject({
			errorClass: 'request_body_too_large',
			status: 413
		});
	});

	it('refuses a chunked body that crosses the cap while streaming', async () => {
		const chunk = new Uint8Array(8);
		const request = {
			headers: new Headers(),
			body: { getReader: () => readerFrom([chunk, chunk, chunk]) }
		} as unknown as Request;
		await expect(readBoundedBytes(request, 16)).rejects.toMatchObject({
			errorClass: 'request_body_too_large',
			status: 413
		});
	});

	it('returns a classified 413 when the project import body is oversized', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const event = {
			url: new URL('http://127.0.0.1:5176/api/local/projects/import'),
			request: {
				headers: new Headers({ 'content-length': String(MAX_LOCAL_IMPORT_BYTES + 1) }),
				body: null
			},
			params: {},
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'local-musicvideoshow',
				platformServices: { localControlPlane: store }
			}
		} as never;
		const response = await importProject(event);
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'request_body_too_large'
		});
	});

	it('returns a classified 413 when the agent chat body is oversized', async () => {
		const request = {
			headers: new Headers({ 'content-length': String(MAX_LOCAL_JSON_BYTES + 1) }),
			body: null
		};
		const event = {
			url: new URL('http://127.0.0.1:5176/api/agent/chat'),
			request,
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'local-musicvideoshow',
				platformServices: { localControlPlane: {} }
			}
		} as never;
		const response = await postChat(event);
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'request_body_too_large',
			error_class: 'request_body_too_large'
		});
	});
});

function referenceEvent(request: unknown) {
	return {
		url: new URL('http://127.0.0.1:5176/api/projects/proj-1/references'),
		params: { projectId: 'proj-1' },
		request,
		platform: { env: {} },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: {}
		}
	} as never;
}

describe('reference upload body limits', () => {
	it('refuses an oversized declared multipart body before parsing it', async () => {
		let parsed = false;
		const request = {
			headers: new Headers({
				'content-length': String(MAX_REFERENCE_IMAGE_BYTES + 100_001)
			}),
			async formData() {
				parsed = true;
				return new FormData();
			}
		};
		const response = await uploadReference(referenceEvent(request));
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'reference_image_size_invalid'
		});
		expect(parsed).toBe(false);
	});

	it('refuses a chunked upload with no declared length', async () => {
		const request = {
			headers: new Headers(),
			async formData() {
				return new FormData();
			}
		};
		const response = await uploadReference(referenceEvent(request));
		expect(response.status).toBe(411);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'reference_image_length_required'
		});
	});

	it('checks file.size before materializing the file bytes', async () => {
		const oversized = new File([new Uint8Array(MAX_REFERENCE_IMAGE_BYTES + 1)], 'big.png', {
			type: 'image/png'
		});
		const form = new FormData();
		form.append('file', oversized);
		const request = {
			headers: new Headers({
				'content-length': String(MAX_REFERENCE_IMAGE_BYTES + 90_000)
			}),
			async formData() {
				return form;
			}
		};
		const response = await uploadReference(referenceEvent(request));
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'reference_image_size_invalid'
		});
	});
});
