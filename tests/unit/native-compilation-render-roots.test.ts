// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { MediaCompilationRenderPlan } from '../../mcp/media-studio.ts';
import { createNativeCompilationRenderPort } from '../../mcp/native-compilation-render.ts';

const roots: string[] = [];

function sandbox(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	roots.push(dir);
	return dir;
}

function plan(filePath: string): MediaCompilationRenderPlan {
	return {
		compilationId: `media-compilation-${'c'.repeat(32)}`,
		projectId: 'project-one',
		title: 'Missing root cut',
		transitionType: 'fade',
		transitionDurationSeconds: 0,
		totalDurationSeconds: 2,
		segments: [
			{
				index: 0,
				id: 'one',
				title: 'One',
				creatorDid: 'did:example:one',
				filePath,
				startTime: 0,
				endTime: 2,
				durationSeconds: 2
			}
		]
	};
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('native render port with a configured-but-absent intake root', () => {
	it('constructs without throwing and still refuses an out-of-root source', async () => {
		const artifactRoot = sandbox('render-port-artifacts-');
		const absentRoot = join(artifactRoot, 'showrunner-uploads');
		const outside = sandbox('render-port-outside-');
		const outsideFile = join(outside, 'clip.mp4');
		writeFileSync(outsideFile, 'not really a video');

		let renderer!: ReturnType<typeof createNativeCompilationRenderPort>;
		expect(() => {
			renderer = createNativeCompilationRenderPort({
				artifactRoot,
				sourceRoots: [absentRoot]
			});
		}).not.toThrow();

		await expect(renderer.render(plan(outsideFile))).rejects.toMatchObject({
			code: 'compilation_source_outside_root'
		});
	});
});
