// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	applySelfDevPatch,
	assertValidWorkspaceSlug,
	buildDevToolEnv,
	checkoutSelfDevWorkspace,
	commitSelfDevWorkspace,
	diffSelfDevWorkspace,
	getSelfDevStatus,
	isStudioRepoAvailable,
	launchSelfUpdateInstall,
	openSelfDevPullRequest,
	readSelfDevFile,
	resolveContainedRepoPath,
	resolveDetachedNodeBin,
	resolveSigningWorkspaceRoot,
	searchSelfDevCode,
	SelfEvolutionError
} from '../../src/lib/server/agent-os/self-evolution';
import { getStudioActionRegistry } from '../../src/lib/server/agent-os/action-registry';
import { GET as selfDevRouteGet } from '../../src/routes/api/local/agent-os/self-dev/+server';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const d of tempDirs.splice(0)) {
		rmSync(d, { recursive: true, force: true });
	}
});

function makeFixtureRepo() {
	const root = makeTempDir('self-dev-repo-');
	const artifacts = join(root, 'runtime-data', 'artifacts');
	mkdirSync(artifacts, { recursive: true });
	const repo = join(root, 'musicvideoshow-media-studio');
	mkdirSync(join(repo, 'src'), { recursive: true });
	writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'showrunner-media-studio', version: '1.0.0' }));
	writeFileSync(
		join(repo, 'src', 'hello.ts'),
		'// SPDX-License-Identifier: MIT\nexport const greeting = "hello";\n'
	);
	execFileSync('git', ['init', '-b', 'dev'], { cwd: repo });
	execFileSync('git', ['config', 'user.email', 'codrive-test@nexartis.local'], { cwd: repo });
	execFileSync('git', ['config', 'user.name', 'Co-Drive Test'], { cwd: repo });
	execFileSync('git', ['add', '-A'], { cwd: repo });
	execFileSync('git', ['commit', '-m', 'chore: initial fixture'], { cwd: repo });

	const env = {
		MEDIA_STUDIO_REPO_ROOT: repo,
		MEDIA_STUDIO_ARTIFACT_ROOT: artifacts
	};
	return { root, repo, artifacts, env };
}

describe('Co-Drive Self-Evolution & Delivery Plane', () => {
	it('registers all 11 studio_dev_* tools in Agent OS Action Registry with strict authority tiers', () => {
		const reg = getStudioActionRegistry();
		const expected: Record<string, string> = {
			studio_dev_status: 'read',
			studio_dev_search_code: 'read',
			studio_dev_read_file: 'read',
			studio_dev_diff: 'read',
			studio_dev_checkout_workspace: 'operator_confirm',
			studio_dev_apply_patch: 'operator_confirm',
			studio_dev_verify: 'operator_confirm',
			studio_dev_commit: 'operator_confirm',
			studio_dev_open_pr: 'operator_confirm',
			studio_dev_install_update: 'operator_confirm',
			studio_dev_rollback_update: 'operator_confirm'
		};
		for (const [name, tier] of Object.entries(expected)) {
			const action = reg.get(name);
			expect(action, `missing ${name}`).toBeDefined();
			expect(action?.family).toBe('self_dev');
			expect(action?.authorityTier).toBe(tier);
		}
	});

	it('enforces slug validation, path containment, and secret file blocking', () => {
		const { repo } = makeFixtureRepo();
		expect(assertValidWorkspaceSlug('Fix-Player-Seek')).toBe('fix-player-seek');
		expect(() => assertValidWorkspaceSlug('../escape')).toThrow(SelfEvolutionError);
		expect(() => resolveContainedRepoPath(repo, '../outside.txt')).toThrow(SelfEvolutionError);
		expect(() => resolveContainedRepoPath(repo, '.env.local')).toThrow(SelfEvolutionError);
		expect(() => resolveContainedRepoPath(repo, '.git/config')).toThrow(SelfEvolutionError);
		expect(() => resolveContainedRepoPath(repo, 'node_modules/pkg/index.js')).toThrow(SelfEvolutionError);
		expect(() => resolveContainedRepoPath(repo, 'showrunner-connection.json')).toThrow(SelfEvolutionError);
		const outside = makeTempDir('self-dev-outside-');
		writeFileSync(join(outside, 'secret.txt'), 'nope');
		symlinkSync(outside, join(repo, 'linked-dir'), 'dir');
		expect(() => resolveContainedRepoPath(repo, 'linked-dir/secret.txt')).toThrow(SelfEvolutionError);
		expect(() => resolveContainedRepoPath(repo, 'linked-dir/new-file.txt')).toThrow(SelfEvolutionError);
		symlinkSync(join(outside, 'missing.txt'), join(repo, 'dangling-link'));
		expect(() => resolveContainedRepoPath(repo, 'dangling-link')).toThrow(SelfEvolutionError);
		expect(resolveContainedRepoPath(repo, 'src/hello.ts').relPath).toBe('src/hello.ts');
	});

	it('executes isolated worktree checkout -> search/read -> SPDX-checked patch -> diff -> commit without touching dev', async () => {
		const { repo, env } = makeFixtureRepo();
		const st0 = await getSelfDevStatus(env);
		expect(st0.activeBranch).toBe('dev');
		expect(st0.worktrees).toHaveLength(0);

		await expect(checkoutSelfDevWorkspace({ slug: 'bad-flag', baseRef: '--orphan' }, env)).rejects.toMatchObject({
			code: 'invalid_base_ref'
		});
		await expect(checkoutSelfDevWorkspace({ slug: 'bad-range', baseRef: 'HEAD..dev' }, env)).rejects.toMatchObject({
			code: 'invalid_base_ref'
		});

		const wt = await checkoutSelfDevWorkspace({ slug: 'improve-greeting' }, env);
		expect(wt.reused).toBe(false);
		expect(wt.branch).toBe('codrive/improve-greeting');
		expect(existsSync(wt.worktreePath)).toBe(true);

		const search = await searchSelfDevCode({ query: 'greeting', workspaceSlug: 'improve-greeting' }, env);
		expect(search.matches).toHaveLength(1);
		expect(search.matches[0].path).toBe('src/hello.ts');

		const read = await readSelfDevFile({ path: 'src/hello.ts', workspaceSlug: 'improve-greeting' }, env);
		expect(read.content).toContain('hello');

		// Refuse creating a new TS file missing SPDX header
		await expect(
			applySelfDevPatch(
				{
					workspaceSlug: 'improve-greeting',
					createFiles: [{ path: 'src/no-license.ts', content: 'export const x = 1;\n' }]
				},
				env
			)
		).rejects.toMatchObject({ code: 'spdx_header_required' });

		// Apply valid surgical edit in isolated worktree
		const patched = await applySelfDevPatch(
			{
				workspaceSlug: 'improve-greeting',
				edits: [
					{
						path: 'src/hello.ts',
						target: 'export const greeting = "hello";',
						replacement: 'export const greeting = "hello from codrive";'
					}
				]
			},
			env
		);
		expect(patched.modifiedFiles).toEqual(['src/hello.ts']);

		// Primary dev repo must remain 100% untouched!
		expect(readFileSync(join(repo, 'src', 'hello.ts'), 'utf8')).toContain('"hello"');

		const diff = await diffSelfDevWorkspace({ workspaceSlug: 'improve-greeting' }, env);
		expect(diff.diffPreview).toContain('hello from codrive');

		const committed = await commitSelfDevWorkspace(
			{ workspaceSlug: 'improve-greeting', message: 'feat(demo): update greeting from Co-Drive' },
			env
		);
		expect(committed.branch).toBe('codrive/improve-greeting');
		expect(committed.verifiedForHead).toBe(false);

		// Fail-closed: PR and install MUST refuse unverified HEAD!
		await expect(
			openSelfDevPullRequest(
				{ workspaceSlug: 'improve-greeting', title: 'Update greeting', body: 'Test PR' },
				env
			)
		).rejects.toMatchObject({ code: 'verification_required' });

		await expect(
			launchSelfUpdateInstall({ workspaceSlug: 'improve-greeting', dryRun: true }, env)
		).rejects.toMatchObject({ code: 'verification_required' });
	});

	it('keeps multi-file applySelfDevPatch atomic on failure and resolves LaunchServices PATH & external node', async () => {
		const { env } = makeFixtureRepo();
		const wt = await checkoutSelfDevWorkspace({ slug: 'atomic-patch-check' }, env);

		// First edit matches, second edit fails -> first file MUST remain completely unmodified!
		await expect(
			applySelfDevPatch(
				{
					workspaceSlug: 'atomic-patch-check',
					edits: [
						{
							path: 'src/hello.ts',
							target: 'export const greeting = "hello";',
							replacement: 'export const greeting = "should-not-write";'
						},
						{
							path: 'src/hello.ts',
							target: 'NON_EXISTENT_LINE_THAT_FAILS',
							replacement: 'boom'
						}
					]
				},
				env
			)
		).rejects.toMatchObject({ code: 'patch_target_not_found' });

		expect(readFileSync(join(wt.worktreePath, 'src', 'hello.ts'), 'utf8')).toContain('"hello"');

		// macOS GUI LaunchServices & Linux/Omarchy desktop PATH hardening
		const toolEnv = buildDevToolEnv({ PATH: '/usr/bin:/bin' });
		expect(toolEnv.PATH).toContain('/opt/homebrew/bin');
		expect(toolEnv.PATH).toContain('/usr/local/bin');
		expect(toolEnv.PATH).toContain('.local/share/mise/shims');
		expect(toolEnv.PATH).toContain('.local/bin');

		// Detached self-update must resolve a Node binary outside any installed bundle
		const detachedNode = resolveDetachedNodeBin();
		expect(detachedNode).not.toContain('.app/Contents/');
		expect(detachedNode).not.toContain('/StudioRuntime/');
	});

	it('does not fall back to hardcoded Desktop/CubicleOS paths and returns HTTP 200 available:false on end-user machines', async () => {
		const emptyDir = makeTempDir('self-dev-end-user-');
		const originalCwd = process.cwd();
		const prevRepoRoot = process.env.MEDIA_STUDIO_REPO_ROOT;
		const prevOzzyWs = process.env.OZZYDEV_WORKSPACE_ROOT;
		const prevCubicleWs = process.env.CUBICLE_WORKSPACE;
		try {
			process.chdir(emptyDir);
			delete process.env.MEDIA_STUDIO_REPO_ROOT;
			delete process.env.OZZYDEV_WORKSPACE_ROOT;
			delete process.env.CUBICLE_WORKSPACE;

			expect(isStudioRepoAvailable({})).toBe(false);
			expect(resolveSigningWorkspaceRoot(emptyDir, {})).toBeNull();

			const remoteRes = await selfDevRouteGet({
				url: new URL('https://studio.musicvideoshow.ai/api/local/agent-os/self-dev'),
				request: new Request('https://studio.musicvideoshow.ai/api/local/agent-os/self-dev', {
					headers: { host: 'studio.musicvideoshow.ai' }
				}),
				locals: {},
				platform: { env: { MEDIA_STUDIO_RUNTIME: 'cloudflare' } }
			} as never);
			expect(remoteRes.status).toBe(503);

			const res = await selfDevRouteGet({
				url: new URL('http://127.0.0.1:5191/api/local/agent-os/self-dev'),
				request: new Request('http://127.0.0.1:5191/api/local/agent-os/self-dev', {
					headers: { host: '127.0.0.1:5191' }
				}),
				locals: {
					user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['operator'] },
					tenantRef: 'local-showrunner',
					platformServices: { localControlPlane: {} }
				},
				platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } }
			} as never);
			expect(res.status).toBe(200);
			expect(res.headers.get('cache-control')).toBe('no-store');
			expect(await res.json()).toEqual({
				ok: true,
				available: false,
				reason: 'studio_repo_not_found'
			});
		} finally {
			process.chdir(originalCwd);
			if (prevRepoRoot === undefined) delete process.env.MEDIA_STUDIO_REPO_ROOT;
			else process.env.MEDIA_STUDIO_REPO_ROOT = prevRepoRoot;
			if (prevOzzyWs === undefined) delete process.env.OZZYDEV_WORKSPACE_ROOT;
			else process.env.OZZYDEV_WORKSPACE_ROOT = prevOzzyWs;
			if (prevCubicleWs === undefined) delete process.env.CUBICLE_WORKSPACE;
			else process.env.CUBICLE_WORKSPACE = prevCubicleWs;
		}
	});
});
