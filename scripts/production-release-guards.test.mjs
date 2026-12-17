// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifySigningResult } from './verify-macos-signing.mjs';

const sha = 'a'.repeat(40);
const remote = sha + '\trefs/heads/prod\n';
const identity = 'Developer ID Application: Fixture (ABCDE12345)';
const oldArgs = process.argv;
afterEach(() => {
	process.argv = oldArgs;
	vi.doUnmock('node:child_process');
	vi.resetModules();
});

describe('production deployment checks with no network or Wrangler process', () => {
	function fixture(first, next = first) {
		const calls = [];
		let reads = 0;
		const run = vi.fn((command, args) => {
			if (command === 'git') {
				if (args[0] === 'rev-parse') return sha;
				if (args[0] === 'status') return '';
				if (args[0] === 'ls-remote') return reads++ ? next : first;
			}
			if (command !== 'pnpm') throw Error('unexpected fixture command');
			calls.push(args);
		});
		vi.doMock('node:child_process', () => ({ execFileSync: run }));
		process.argv = ['node', 'deploy-prod.mjs', 'web'];
		return { calls, deploy: () => import('./deploy-prod.mjs') };
	}
	it('accepts the exact tab-separated production tip and deploys only after the second check', async () => {
		const { calls, deploy } = fixture(remote);
		await deploy();
		expect(calls.at(-2)).toEqual(['run', 'build']);
		expect(calls.at(-1)).toContain('deploy');
		expect(calls.at(-1)).toContain(sha);
	});

	it.each([
		['missing', ''], ['other revision', remote.replace(sha, 'b'.repeat(40))],
		['wrong ref', remote.replace('prod', 'dev')], ['extra row', remote + remote],
		['malformed', sha]
	])('refuses %s before a deployment', async (_, row) => {
		const { calls, deploy } = fixture(row);
		await expect(deploy()).rejects.toThrow('not_current_studio_production_commit');
		expect(calls).toEqual([]);
	});

	it('refuses the upload if production advances during the web build', async () => {
		const { calls, deploy } = fixture(remote, remote.replace(sha, 'b'.repeat(40)));
		await expect(deploy()).rejects.toThrow('not_current_studio_production_commit');
		expect(calls.at(-1)).toEqual(['run', 'build']);
	});
});

describe('distribution evidence', () => {
	const artifact = resolve('test.app');
	const good = {
		ok: true, mode: 'sign', artifact, identity,
		steps: ['codesign-nested', 'codesign', 'codesign-verify', 'notarize', 'staple',
			'staple-validate', 'spctl-assess'].map(step => ({ step, status: 'ok' }))
	};
	it('requires matching artifact, identity and successful terminal checks', () => {
		const check = result => verifySigningResult(result, artifact, identity, 'distribution');
		expect(() => check(good)).not.toThrow();
		for (const change of [
			{ ok: false }, { mode: 'ad-hoc-sign' }, { dryRun: true }, { identity: '-' },
			{ artifact: resolve('another.app') }, { steps: good.steps.slice(1) },
			{ steps: good.steps.map(s => s.step === 'spctl-assess' ? { ...s, advisory: true } : s) },
			{ steps: good.steps.map(s => s.step === 'staple-validate' ? { ...s, status: 'failed' } : s) }
		]) expect(() => check({ ...good, ...change })).toThrow('ms_package_signing_evidence_invalid');
	});
	it('allows sign-only evidence only for a non-distributable build', () => {
		const signed = { ...good, steps: good.steps.slice(0, 3) };
		expect(() => verifySigningResult(signed, artifact, identity, 'distribution')).toThrow();
		expect(() => verifySigningResult(signed, artifact, identity, 'sign-only')).not.toThrow();
	});

	it('rejects missing distribution prerequisites before building or signing', () => {
		const root = mkdtempSync(join(tmpdir(), 'studio-package-'));
		const script = resolve('desktop/package/build-dmg.sh');
		const invoke = (env = {}, args = []) => spawnSync('bash', [script, ...args], {
			encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, OZZYDEV_WORKSPACE_ROOT: root, ...env }
		});
		try {
			expect(invoke({}, ['--plan']).status).toBe(0);
			expect(invoke().stderr).toContain('ms_package_sign_tool_absent');
			const bin = join(root, 'nexartis-ozzydev/bin');
			mkdirSync(bin, { recursive: true });
			writeFileSync(join(bin, 'ozzydev-artifact-sign.mjs'), 'throw Error("unexpected signing")');
			expect(invoke({}, ['--sign-only']).stderr).toContain('ms_package_signing_identity_unset');
			expect(invoke({ APPLE_SIGNING_IDENTITY: '-' }).stderr).toContain('ms_package_signing_identity_invalid');
			expect(invoke({ APPLE_SIGNING_IDENTITY: identity }).stderr).toContain('ms_package_notary_profile_unset');
			expect(readFileSync(script, 'utf8')).not.toMatch(/^\s*(?:codesign|xcrun notarytool|spctl)\s/m);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
