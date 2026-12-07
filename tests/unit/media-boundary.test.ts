// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	checkContainment,
	resolveArtifactRoot,
	resolveMediaRoots
} from '../../src/lib/server/media-boundary';

const tempDirs: string[] = [];

function sandbox(): string {
	const dir = mkdtempSync(join(tmpdir(), 'media-boundary-'));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('media containment boundary', () => {
	it('allows a media file inside an allowed root', () => {
		const root = sandbox();
		const media = join(root, 'clip.mp4');
		writeFileSync(media, 'x');
		const verdict = checkContainment(media, [root]);
		expect(verdict.allowed).toBe(true);
		// macOS reaches tmpdir through the /var → /private/var symlink, so the
		// verdict carries the canonical path rather than the raw one.
		expect(verdict.allowed === true && verdict.canonical).toBe(realpathSync(media));
	});

	it('includes the configured incoming root so Label Review can save admitted sources', () => {
		const incoming = sandbox();
		const media = join(incoming, 'admitted.mp4');
		writeFileSync(media, 'x');
		const roots = resolveMediaRoots({ MEDIA_STUDIO_INCOMING_ROOT: incoming });
		expect(roots.roots).toContain(resolve(incoming));
		expect(checkContainment(media, roots.roots).allowed).toBe(true);
	});

	it('refuses a file outside every allowed root', () => {
		const root = sandbox();
		const outside = sandbox();
		const secret = join(outside, 'notes.txt');
		writeFileSync(secret, 'x');
		const verdict = checkContainment(secret, [root]);
		expect(verdict.allowed).toBe(false);
		expect(verdict.allowed === false && verdict.reason).toBe('outside_media_roots');
	});

	it('refuses dotenv and key material even when it sits inside an allowed root', () => {
		const root = sandbox();
		writeFileSync(join(root, '.env'), 'SECRET=1');
		writeFileSync(join(root, 'deploy.pem'), 'KEY');
		mkdirSync(join(root, '.git'));
		writeFileSync(join(root, '.git', 'config'), 'x');

		for (const name of ['.env', 'deploy.pem', join('.git', 'config')]) {
			const verdict = checkContainment(join(root, name), [root]);
			expect(verdict.allowed, `${name} must be refused`).toBe(false);
		}
	});

	it('refuses credential files and directories wherever they sit in an allowed root', () => {
		const root = sandbox();
		const credentialPaths: Array<[string, string]> = [
			['.npmrc', '//registry:_authToken=secret'],
			['.netrc', 'machine example login x password y'],
			['.git-credentials', 'https://user:pass@example'],
			[join('.aws', 'credentials'), '[default]'],
			[join('.ssh', 'id_rsa'), 'PRIVATE KEY'],
			[join('.docker', 'config.json'), '{}'],
			[join('.kube', 'config'), 'apiVersion: v1'],
			[join('.config', 'gcloud', 'credentials.db'), 'gcloud']
		];
		for (const [relativePath, contents] of credentialPaths) {
			const target = join(root, relativePath);
			mkdirSync(join(target, '..'), { recursive: true });
			writeFileSync(target, contents);
			const verdict = checkContainment(target, [root]);
			expect(verdict.allowed, `${relativePath} must be refused`).toBe(false);
		}
		const media = join(root, 'clip.mp4');
		writeFileSync(media, 'x');
		expect(checkContainment(media, [root]).allowed).toBe(true);
	});

	it('refuses a symlink that escapes an allowed root', () => {
		const root = sandbox();
		const outside = sandbox();
		const target = join(outside, 'escape.mp4');
		writeFileSync(target, 'x');
		const link = join(root, 'link.mp4');
		symlinkSync(target, link);

		const verdict = checkContainment(link, [root]);
		expect(verdict.allowed).toBe(false);
	});

	it('never treats the workspace root or a dated test-run directory as the artifact root', () => {
		const artifactRoot = resolveArtifactRoot({});
		expect(artifactRoot.endsWith(join('.media-studio', 'artifacts'))).toBe(true);
		expect(artifactRoot).not.toContain('aimvs-test-run');
		expect(artifactRoot).not.toContain('compilation-live');
	});

	it('does not admit the workspace root as a read root', () => {
		const { roots } = resolveMediaRoots({});
		const workspaceRoot = resolve(process.cwd(), '..');
		// The pre-fix stream route allowed `..`; that is what made the repo's own
		// .env streamable. It must never come back.
		expect(roots).not.toContain(workspaceRoot);
		expect(roots).not.toContain(process.cwd());
	});

	it('honours a configured artifact root and intake roots', () => {
		const artifact = sandbox();
		const intake = sandbox();
		const { artifactRoot, roots } = resolveMediaRoots({
			MEDIA_STUDIO_ARTIFACT_ROOT: artifact,
			MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([intake])
		});
		expect(artifactRoot).toBe(artifact);
		expect(roots).toContain(artifact);
		expect(roots).toContain(intake);
	});

	it('refuses a malformed intake-root configuration instead of narrowing silently', () => {
		expect(() => resolveMediaRoots({ MEDIA_STUDIO_SOURCE_ROOTS_JSON: 'not-json' })).toThrow(
			/source_media_roots_invalid/
		);
	});

	it('refuses a relative configured artifact root', () => {
		const { artifactRoot } = resolveMediaRoots({ MEDIA_STUDIO_ARTIFACT_ROOT: 'relative/path' });
		expect(artifactRoot.endsWith(join('.media-studio', 'artifacts'))).toBe(true);
	});

	it('emits an absent configured root as an absolute boundary without touching the disk', () => {
		const missing = join(sandbox(), 'not-created-yet');
		const { roots } = resolveMediaRoots({
			MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([missing])
		});
		expect(roots).toContain(resolve(missing));
	});

	it('keeps the default showrunner-uploads root even when the directory is absent', () => {
		const { roots } = resolveMediaRoots({});
		expect(roots).toContain(resolve(process.cwd(), 'showrunner-uploads'));
	});
});
