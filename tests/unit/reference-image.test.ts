// SPDX-License-Identifier: MIT
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';

import { inspectReferenceImage } from '$lib/server/reference-image';
import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function image(format: 'png' | 'jpeg', width = 640, height = 480): Promise<Buffer> {
	const pipeline = sharp({
		create: { width, height, channels: 4, background: { r: 120, g: 40, b: 220, alpha: 0.75 } }
	});
	return format === 'png' ? pipeline.png().toBuffer() : pipeline.jpeg().toBuffer();
}

describe('reference image custody', () => {
	it('recognizes complete PNG and JPEG bytes and rejects mismatches and truncation', async () => {
		const png = await image('png');
		const jpeg = await image('jpeg');
		expect(inspectReferenceImage(png, 'image/png')).toMatchObject({
			mediaType: 'image/png',
			width: 640,
			height: 480
		});
		expect(inspectReferenceImage(jpeg, 'image/jpeg')).toMatchObject({ mediaType: 'image/jpeg' });
		expect(() => inspectReferenceImage(png, 'image/jpeg')).toThrow(/does not match/u);
		expect(() => inspectReferenceImage(png.subarray(0, 40), 'image/png')).toThrow(/truncated/u);
		expect(() => inspectReferenceImage(new TextEncoder().encode('<svg/>'), 'image/jpeg')).toThrow(
			/Only decoded PNG and JPEG/u
		);
	});

	it('rejects dimensions outside the Seedance reference envelope', async () => {
		const tooSmall = await image('png', 299, 300);
		const tooWide = await image('jpeg', 800, 300);
		expect(() => inspectReferenceImage(tooSmall, 'image/png')).toThrow(/300–6000px/u);
		expect(() => inspectReferenceImage(tooWide, 'image/jpeg')).toThrow(/aspect ratio/u);
	});

	it('normalizes, deduplicates, persists, and integrity-checks local references', async () => {
		const root = join(tmpdir(), `media-studio-reference-${randomUUID()}`);
		roots.push(root);
		mkdirSync(root, { recursive: true });
		const path = join(root, 'studio.sqlite');
		const artifactRoot = join(root, 'artifacts');
		const store = createLocalSqliteControlPlaneStore({ path, artifactRoot });
		store.createProject({ id: 'reference-project', tenantRef: 'test', name: 'References' });
		const source = await image('png');
		const first = await store.saveReferenceImage({
			projectId: 'reference-project',
			bytes: source,
			declaredMediaType: 'image/png',
			createdBy: 'operator'
		});
		const duplicate = await store.saveReferenceImage({
			projectId: 'reference-project',
			bytes: source,
			declaredMediaType: 'image/png',
			createdBy: 'operator'
		});
		expect(duplicate.id).toBe(first.id);
		expect(first.privateLocator.startsWith(artifactRoot)).toBe(true);
		expect(readFileSync(first.privateLocator).byteLength).toBe(first.byteLength);
		expect(
			(await store.serveReferenceAsset('reference-project', first.id).arrayBuffer()).byteLength
		).toBe(first.byteLength);
		store.close();

		const restarted = createLocalSqliteControlPlaneStore({ path, artifactRoot });
		expect(restarted.getReferenceAsset('reference-project', first.id)).toMatchObject({
			sha256: first.sha256,
			width: 640,
			height: 480
		});
		restarted.close();
	});
});
