// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Co-Drive Self-Evolution & Delivery Plane (`self-evolution.ts`).
// Gives the Co-Drive Agent structured, path-confined, receipt-audited capabilities to:
//   1. Inspect & search the studio codebase (read tier)
//   2. Check out isolated `git worktree` workspaces on `codrive/<slug>` (operator_confirm)
//   3. Apply surgical patches / new files with secret & SPDX containment (operator_confirm)
//   4. Run the canonical 5-gate verification battery & bind a verified tree digest (operator_confirm)
//   5. Commit single-intent improvements inside the isolated worktree (operator_confirm)
//   6. Open audited GitHub Pull Requests to `dev` (operator_confirm, requires verified HEAD)
//   7. Build, sign, install, relaunch & health-verify desktop updates via detached handoff
//      with automatic backup rollback on failure (operator_confirm, requires verified HEAD)

import { workstationStateDir } from '../working-storage-plan.ts';
import { execFile, spawn } from 'node:child_process';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { writeJsonAtomicSync } from '../atomic-file';
import { resolveArtifactRoot } from '../media-boundary';

const execFileAsync = promisify(execFile);

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,48}$/u;
const PROTECTED_BRANCHES = new Set(['main', 'master', 'dev', 'production', 'prod']);
const BLOCKED_PATH_PATTERNS = [
	/(?:^|\/)\.git(?:\/|$)/iu,
	/(?:^|\/)node_modules(?:\/|$)/iu,
	/(?:^|\/)\.env(?:\.|$)/iu,
	/(?:^|\/)showrunner-connection\.json$/iu,
	/(?:^|\/)mcp_config\.json$/iu,
	/(?:^|\/)agent-os-oauth\.db/iu,
	/(?:^|\/)\.npmrc$/iu,
	/\.(?:pem|key|p12|crt|keystore)$/iu
];

export class SelfEvolutionError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = 'SelfEvolutionError';
	}
}

export interface SelfDevVerificationReceipt {
	slug: string;
	branch: string;
	headSha: string;
	treeHash: string;
	verifiedAt: string;
	passed: boolean;
	gates: {
		check: { ok: boolean; summary: string };
		eslint: { ok: boolean; summary: string };
		designTokens: { ok: boolean; summary: string };
		license: { ok: boolean; summary: string };
		tests: { ok: boolean; summary: string; scope: string };
	};
}

export interface SelfDevInstallStatus {
	jobId: string;
	mode: 'install' | 'rollback';
	slug: string | null;
	branch: string | null;
	commitSha: string | null;
	worktreePath: string;
	appDest: string;
	phase:
		| 'building'
		| 'stopping_app'
		| 'installing'
		| 'relaunching'
		| 'verified'
		| 'rolling_back'
		| 'rolled_back'
		| 'failed';
	startedAt?: string;
	completedAt?: string;
	updatedAt: string;
	error?: string;
	backupAvailable?: string | null;
	restoredFrom?: string | null;
	logs?: string[];
}

interface SelfDevStateFile {
	verifications: Record<string, SelfDevVerificationReceipt>;
	pullRequests: Record<string, { url: string; number: number | null; openedAt: string; headSha: string }>;
}

function isStudioRepoRoot(dir: string): boolean {
	try {
		if (!existsSync(join(dir, '.git'))) return false;
		const pkgPath = join(dir, 'package.json');
		if (!existsSync(pkgPath)) return false;
		const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string };
		return pkg.name === 'showrunner-media-studio';
	} catch {
		return false;
	}
}

export function resolveStudioRepoRoot(runtimeEnv: Record<string, unknown> = { ...process.env }): string {
	const candidates: string[] = [];
	const explicit = typeof runtimeEnv.MEDIA_STUDIO_REPO_ROOT === 'string' ? runtimeEnv.MEDIA_STUDIO_REPO_ROOT.trim() : '';
	if (explicit) candidates.push(resolve(explicit));
	candidates.push(process.cwd());
	const wsRoot =
		(typeof runtimeEnv.OZZYDEV_WORKSPACE_ROOT === 'string' && runtimeEnv.OZZYDEV_WORKSPACE_ROOT.trim()) ||
		(typeof runtimeEnv.CUBICLE_WORKSPACE === 'string' && runtimeEnv.CUBICLE_WORKSPACE.trim()) ||
		'';
	if (wsRoot) candidates.push(join(resolve(wsRoot), 'musicvideoshow-media-studio'));

	for (const candidate of candidates) {
		if (isStudioRepoRoot(candidate)) return realpathSync(candidate);
	}
	throw new SelfEvolutionError(
		'studio_repo_not_found',
		'Could not locate the Showrunner Media Studio git repository. Set MEDIA_STUDIO_REPO_ROOT to enable Co-Drive self-evolution.',
		412
	);
}

export function isStudioRepoAvailable(runtimeEnv: Record<string, unknown> = { ...process.env }): boolean {
	try {
		resolveStudioRepoRoot(runtimeEnv);
		return true;
	} catch {
		return false;
	}
}

export function resolveSigningWorkspaceRoot(
	repoRoot: string,
	runtimeEnv: Record<string, unknown> = { ...process.env }
): string | null {
	const candidates = [
		typeof runtimeEnv.OZZYDEV_WORKSPACE_ROOT === 'string' ? runtimeEnv.OZZYDEV_WORKSPACE_ROOT.trim() : '',
		typeof runtimeEnv.CUBICLE_WORKSPACE === 'string' ? runtimeEnv.CUBICLE_WORKSPACE.trim() : '',
		dirname(repoRoot)
	].filter(Boolean);
	for (const c of candidates) {
		const abs = resolve(c);
		if (existsSync(join(abs, 'nexartis-ozzydev', 'bin', 'ozzydev-artifact-sign.mjs'))) {
			return abs;
		}
	}
	return null;
}

function selfDevDataDir(runtimeEnv: Record<string, unknown> = { ...process.env }): string {
	return join(workstationStateDir(resolveArtifactRoot(runtimeEnv)), 'self-dev');
}

function selfDevWorktreesRoot(runtimeEnv: Record<string, unknown> = { ...process.env }): string {
	return join(selfDevDataDir(runtimeEnv), 'worktrees');
}

function selfDevStatePath(runtimeEnv: Record<string, unknown> = { ...process.env }): string {
	return join(selfDevDataDir(runtimeEnv), 'state.json');
}

export function selfDevInstallStatusPath(runtimeEnv: Record<string, unknown> = { ...process.env }): string {
	return join(selfDevDataDir(runtimeEnv), 'install-status.json');
}

function readSelfDevState(runtimeEnv: Record<string, unknown>): SelfDevStateFile {
	const p = selfDevStatePath(runtimeEnv);
	try {
		if (!existsSync(p)) return { verifications: {}, pullRequests: {} };
		const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<SelfDevStateFile>;
		return {
			verifications: parsed.verifications && typeof parsed.verifications === 'object' ? parsed.verifications : {},
			pullRequests: parsed.pullRequests && typeof parsed.pullRequests === 'object' ? parsed.pullRequests : {}
		};
	} catch {
		return { verifications: {}, pullRequests: {} };
	}
}

function saveSelfDevState(state: SelfDevStateFile, runtimeEnv: Record<string, unknown>): void {
	writeJsonAtomicSync(selfDevStatePath(runtimeEnv), state);
}

export function readSelfDevInstallStatus(
	runtimeEnv: Record<string, unknown> = { ...process.env }
): SelfDevInstallStatus | null {
	const p = selfDevInstallStatusPath(runtimeEnv);
	try {
		if (!existsSync(p)) return null;
		return JSON.parse(readFileSync(p, 'utf8')) as SelfDevInstallStatus;
	} catch {
		return null;
	}
}

export function assertValidWorkspaceSlug(rawSlug: string): string {
	const slug = rawSlug.trim().toLowerCase();
	if (!SLUG_RE.test(slug)) {
		throw new SelfEvolutionError(
			'invalid_workspace_slug',
			'Workspace slug must be 2–49 lowercase alphanumeric/hyphen characters (e.g. "improve-player-seek").'
		);
	}
	return slug;
}

export function resolveContainedRepoPath(rootDir: string, relPath: string): { absPath: string; relPath: string } {
	const trimmed = relPath.trim().replace(/\\/gu, '/');
	if (!trimmed || isAbsolute(trimmed) || trimmed.startsWith('~') || trimmed.includes('\0')) {
		throw new SelfEvolutionError('path_outside_workspace', `Path must be relative to the workspace root: ${relPath}`, 403);
	}
	for (const re of BLOCKED_PATH_PATTERNS) {
		if (re.test(trimmed)) {
			throw new SelfEvolutionError(
				'sensitive_path_blocked',
				`Access to protected or secret path is forbidden: ${trimmed}`,
				403
			);
		}
	}
	const realRoot = realpathSync(rootDir);
	const resolved = resolve(realRoot, trimmed);
	const rel = relative(realRoot, resolved);
	if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
		throw new SelfEvolutionError('path_outside_workspace', `Path escapes workspace boundary: ${relPath}`, 403);
	}
	const normalizedRel = rel.split(sep).join('/');
	for (const re of BLOCKED_PATH_PATTERNS) {
		if (re.test(normalizedRel)) {
			throw new SelfEvolutionError(
				'sensitive_path_blocked',
				`Access to protected or secret path is forbidden: ${normalizedRel}`,
				403
			);
		}
	}
	// Walk every existing prefix (including dangling leaf symlinks) to reject ancestor symlink escapes.
	const leafStat = lstatSync(resolved, { throwIfNoEntry: false });
	if (leafStat?.isSymbolicLink() && !existsSync(resolved)) {
		throw new SelfEvolutionError('symlink_escapes_workspace', `Dangling symlink is not allowed: ${relPath}`, 403);
	}
	let cursor = resolved;
	while (cursor !== realRoot) {
		const st = lstatSync(cursor, { throwIfNoEntry: false });
		if (st) {
			const target = realpathSync(cursor);
			const targetRel = relative(realRoot, target);
			if (targetRel.startsWith('..') || isAbsolute(targetRel)) {
				throw new SelfEvolutionError('symlink_escapes_workspace', `Symlink escapes workspace boundary: ${relPath}`, 403);
			}
			const canonicalRel = targetRel.split(sep).join('/');
			for (const re of BLOCKED_PATH_PATTERNS) {
				if (canonicalRel && re.test(canonicalRel)) {
					throw new SelfEvolutionError(
						'sensitive_path_blocked',
						`Access to protected or secret path is forbidden: ${canonicalRel}`,
						403
					);
				}
			}
			break;
		}
		const parent = dirname(cursor);
		if (parent === cursor) break;
		cursor = parent;
	}
	return { absPath: resolved, relPath: normalizedRel };
}

export function buildDevToolEnv(extraEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
	const home = homedir();
	const requiredPaths = [
		join(home, '.local', 'share', 'mise', 'shims'),
		join(home, '.local', 'bin'),
		join(home, '.deno', 'bin'),
		'/opt/homebrew/bin',
		'/opt/homebrew/sbin',
		'/usr/local/bin',
		join(home, '.local', 'share', 'pnpm'),
		join(home, '.volta', 'bin'),
		'/usr/bin',
		'/bin',
		'/usr/sbin',
		'/sbin'
	];
	const existing = String(extraEnv.PATH ?? process.env.PATH ?? '')
		.split(':')
		.map((p) => p.trim())
		.filter(Boolean);
	const merged: string[] = [];
	for (const p of [...requiredPaths, ...existing]) {
		if (!merged.includes(p)) merged.push(p);
	}
	return {
		...process.env,
		...extraEnv,
		PATH: merged.join(':')
	};
}

export function resolveDetachedNodeBin(): string {
	// Never spawn the detached self-updater with the Node binary inside the installed app bundle
	// (macOS `.app/Contents/` or Linux `StudioRuntime/node`), because self-update stops and replaces it!
	const home = homedir();
	const externalCandidates = [
		join(home, '.local', 'share', 'mise', 'shims', 'node'),
		join(home, '.local', 'bin', 'node'),
		'/opt/homebrew/bin/node',
		'/usr/local/bin/node',
		'/usr/bin/node'
	];
	for (const candidate of externalCandidates) {
		if (existsSync(candidate)) return candidate;
	}
	if (!process.execPath.includes('.app/Contents/') && !process.execPath.includes('/StudioRuntime/')) {
		return process.execPath;
	}
	throw new SelfEvolutionError(
		'external_node_required',
		'Detached self-update requires a system Node.js binary outside the installed Showrunner Media Studio bundle (e.g. /opt/homebrew/bin/node or /usr/bin/node).',
		412
	);
}

async function runBin(
	bin: string,
	args: readonly string[],
	cwd: string,
	timeoutMs = 60_000,
	extraEnv: Record<string, string> = {}
): Promise<{ stdout: string; stderr: string }> {
	const res = await execFileAsync(bin, [...args], {
		cwd,
		timeout: timeoutMs,
		maxBuffer: 16 * 1024 * 1024,
		env: buildDevToolEnv(extraEnv)
	});
	return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
}

async function computeWorkingTreeHash(worktreeDir: string): Promise<{ headSha: string; treeHash: string; dirty: boolean }> {
	const headSha = (await runBin('git', ['rev-parse', 'HEAD'], worktreeDir, 10_000)).stdout.trim();
	const statusOut = (await runBin('git', ['status', '--porcelain'], worktreeDir, 10_000)).stdout.trim();
	const dirty = statusOut.length > 0;
	if (!dirty) {
		const treeHash = (await runBin('git', ['rev-parse', 'HEAD^{tree}'], worktreeDir, 10_000)).stdout.trim();
		return { headSha, treeHash, dirty: false };
	}
	// Hash current tracked diff AND untracked non-ignored file contents deterministically against HEAD
	const [diffOutRes, untrackedRes] = await Promise.all([
		runBin('git', ['diff', 'HEAD'], worktreeDir, 15_000),
		runBin('git', ['ls-files', '--others', '--exclude-standard'], worktreeDir, 10_000)
	]);
	const { createHash } = await import('node:crypto');
	const hash = createHash('sha256')
		.update(headSha)
		.update('\n')
		.update(statusOut)
		.update('\n')
		.update(diffOutRes.stdout);
	const untrackedFiles = untrackedRes.stdout
		.split('\n')
		.map((s) => s.trim())
		.filter(Boolean)
		.sort();
	for (const rel of untrackedFiles) {
		const abs = join(worktreeDir, rel);
		if (existsSync(abs) && !lstatSync(abs).isDirectory()) {
			hash.update('\n---UNTRACKED:').update(rel).update('---\n').update(readFileSync(abs));
		}
	}
	return { headSha, treeHash: `dirty:${hash.digest('hex')}`, dirty: true };
}

function resolveWorktreeDir(
	slug: string | undefined,
	repoRoot: string,
	runtimeEnv: Record<string, unknown>,
	requireWorktree: boolean
): { dir: string; slug: string | null } {
	if (!slug?.trim()) {
		if (requireWorktree) {
			throw new SelfEvolutionError(
				'workspace_slug_required',
				'Mutations require an isolated Co-Drive worktree. Call studio_dev_checkout_workspace first and pass its workspaceSlug.'
			);
		}
		return { dir: repoRoot, slug: null };
	}
	const clean = assertValidWorkspaceSlug(slug);
	const wt = join(selfDevWorktreesRoot(runtimeEnv), clean);
	if (!existsSync(join(wt, '.git'))) {
		throw new SelfEvolutionError(
			'workspace_not_found',
			`Co-Drive worktree "${clean}" does not exist. Call studio_dev_checkout_workspace({ slug: "${clean}" }) first.`,
			404
		);
	}
	return { dir: realpathSync(wt), slug: clean };
}

export async function getSelfDevStatus(runtimeEnv: Record<string, unknown> = { ...process.env }) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const [branchRes, headRes, statusRes, wtRes] = await Promise.all([
		runBin('git', ['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot, 10_000),
		runBin('git', ['rev-parse', '--short', 'HEAD'], repoRoot, 10_000),
		runBin('git', ['status', '--porcelain'], repoRoot, 10_000),
		runBin('git', ['worktree', 'list', '--porcelain'], repoRoot, 10_000)
	]);

	const wtRoot = selfDevWorktreesRoot(runtimeEnv);
	const worktrees: Array<{ slug: string; path: string; branch: string; head: string; verified: boolean }> = [];
	const state = readSelfDevState(runtimeEnv);
	const blocks = wtRes.stdout.split(/\n\n+/u).filter(Boolean);
	for (const block of blocks) {
		const wtLine = block.match(/^worktree\s+(.+)$/mu)?.[1]?.trim();
		const headLine = block.match(/^HEAD\s+([a-f0-9]+)$/mu)?.[1]?.trim() ?? '';
		const brLine = block.match(/^branch\s+refs\/heads\/(.+)$/mu)?.[1]?.trim() ?? 'detached';
		if (wtLine && wtLine.startsWith(wtRoot)) {
			const slug = relative(wtRoot, wtLine);
			const ver = state.verifications[slug];
			worktrees.push({
				slug,
				path: wtLine,
				branch: brLine,
				head: headLine.slice(0, 10),
				verified: Boolean(ver?.passed && ver.headSha === headLine)
			});
		}
	}

	let ghAuthenticated: boolean;
	try {
		await runBin('gh', ['auth', 'status'], repoRoot, 8_000);
		ghAuthenticated = true;
	} catch {
		ghAuthenticated = false;
	}

	const signingWorkspace = resolveSigningWorkspaceRoot(repoRoot, runtimeEnv);
	const installStatus = readSelfDevInstallStatus(runtimeEnv);
	const signingReady = process.platform === 'linux' ? true : Boolean(signingWorkspace);

	return {
		ok: true as const,
		available: true as const,
		repoRoot,
		activeBranch: branchRes.stdout.trim(),
		headShort: headRes.stdout.trim(),
		dirtyFileCount: statusRes.stdout.trim() ? statusRes.stdout.trim().split('\n').length : 0,
		worktrees,
		ghAuthenticated,
		signingReady,
		signingWorkspace,
		installStatus,
		pullRequests: state.pullRequests
	};
}

export async function checkoutSelfDevWorkspace(
	input: { slug: string; baseRef?: string },
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const slug = assertValidWorkspaceSlug(input.slug);
	const branchName = `codrive/${slug}`;
	const wtRoot = selfDevWorktreesRoot(runtimeEnv);
	mkdirSync(wtRoot, { recursive: true });
	const wtDir = join(wtRoot, slug);

	if (existsSync(join(wtDir, '.git'))) {
		const { headSha, dirty } = await computeWorkingTreeHash(wtDir);
		const branch = (await runBin('git', ['rev-parse', '--abbrev-ref', 'HEAD'], wtDir, 10_000)).stdout.trim();
		return {
			ok: true as const,
			reused: true,
			slug,
			branch,
			worktreePath: wtDir,
			headSha,
			dirty
		};
	}

	const baseRef = input.baseRef?.trim() || 'HEAD';
	if (/[^a-zA-Z0-9._/-]/u.test(baseRef) || baseRef.startsWith('-') || baseRef.includes('..')) {
		throw new SelfEvolutionError('invalid_base_ref', `Invalid git ref: ${baseRef}`);
	}

	// Verify whether codrive/<slug> branch already exists locally
	let branchExists: boolean;
	try {
		await runBin('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], repoRoot, 8_000);
		branchExists = true;
	} catch {
		branchExists = false;
	}

	if (branchExists) {
		await runBin('git', ['worktree', 'add', wtDir, branchName], repoRoot, 30_000);
	} else {
		await runBin('git', ['worktree', 'add', '-b', branchName, wtDir, baseRef], repoRoot, 30_000);
	}

	// Link node_modules from primary repo if absent so check/eslint/vitest/build work instantly in worktree
	const primaryNodeModules = join(repoRoot, 'node_modules');
	const wtNodeModules = join(wtDir, 'node_modules');
	if (existsSync(primaryNodeModules) && !existsSync(wtNodeModules)) {
		const { symlinkSync } = await import('node:fs');
		symlinkSync(primaryNodeModules, wtNodeModules, 'dir');
	}

	const { headSha, dirty } = await computeWorkingTreeHash(wtDir);
	return {
		ok: true as const,
		reused: false,
		slug,
		branch: branchName,
		worktreePath: wtDir,
		headSha,
		dirty
	};
}

export async function searchSelfDevCode(
	input: { query: string; workspaceSlug?: string; pathPrefix?: string; maxResults?: number },
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const { dir } = resolveWorktreeDir(input.workspaceSlug, repoRoot, runtimeEnv, false);
	const query = input.query.trim();
	if (!query || query.length > 200) {
		throw new SelfEvolutionError('invalid_query', 'Search query must be 1–200 characters.');
	}
	const maxResults = Math.max(1, Math.min(80, input.maxResults ?? 40));
	const args = ['grep', '-n', '-I', '--fixed-strings', '--max-count', '10', '-e', query];
	if (input.pathPrefix?.trim()) {
		const { relPath } = resolveContainedRepoPath(dir, input.pathPrefix.trim());
		args.push('--', relPath);
	}
	try {
		const { stdout } = await runBin('git', args, dir, 15_000);
		const lines = stdout
			.split('\n')
			.filter(Boolean)
			.slice(0, maxResults)
			.map((line) => {
				const firstColon = line.indexOf(':');
				const secondColon = line.indexOf(':', firstColon + 1);
				if (firstColon > 0 && secondColon > firstColon) {
					return {
						path: line.slice(0, firstColon),
						line: Number(line.slice(firstColon + 1, secondColon)),
						snippet: line.slice(secondColon + 1).slice(0, 240)
					};
				}
				return { path: '', line: 0, snippet: line.slice(0, 240) };
			});
		return { ok: true as const, query, totalReturned: lines.length, matches: lines };
	} catch (err) {
		// git grep exits 1 when no matches
		const code = (err as { code?: number })?.code;
		if (code === 1) return { ok: true as const, query, totalReturned: 0, matches: [] };
		throw err;
	}
}

export async function readSelfDevFile(
	input: { path: string; workspaceSlug?: string; startLine?: number; endLine?: number },
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const { dir } = resolveWorktreeDir(input.workspaceSlug, repoRoot, runtimeEnv, false);
	const { absPath, relPath } = resolveContainedRepoPath(dir, input.path);
	if (!existsSync(absPath)) {
		throw new SelfEvolutionError('file_not_found', `File not found: ${relPath}`, 404);
	}
	const raw = readFileSync(absPath, 'utf8');
	const allLines = raw.split('\n');
	const start = Math.max(1, input.startLine ?? 1);
	const end = Math.min(allLines.length, input.endLine ?? start + 249);
	if (end - start + 1 > 400) {
		throw new SelfEvolutionError('read_range_too_large', 'Maximum 400 lines per read call.');
	}
	const content = allLines
		.slice(start - 1, end)
		.map((l, idx) => `${start + idx}: ${l}`)
		.join('\n');
	return {
		ok: true as const,
		path: relPath,
		startLine: start,
		endLine: end,
		totalLines: allLines.length,
		content
	};
}

export async function applySelfDevPatch(
	input: {
		workspaceSlug: string;
		edits?: Array<{ path: string; target: string; replacement: string }>;
		createFiles?: Array<{ path: string; content: string; overwrite?: boolean }>;
	},
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const { dir, slug } = resolveWorktreeDir(input.workspaceSlug, repoRoot, runtimeEnv, true);

	// Double-check the worktree is NOT on a protected branch
	const branch = (await runBin('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir, 8_000)).stdout.trim();
	if (PROTECTED_BRANCHES.has(branch)) {
		throw new SelfEvolutionError(
			'protected_branch_refused',
			`Refused to modify protected branch "${branch}". Use a codrive/<slug> worktree.`,
			403
		);
	}

	const edits = input.edits ?? [];
	const createFiles = input.createFiles ?? [];
	if (edits.length === 0 && createFiles.length === 0) {
		throw new SelfEvolutionError('empty_patch', 'Provide at least one edit or createFiles entry.');
	}

	// Stage 1: Pre-validate every edit and new file in memory so a failure never leaves partial writes
	const plannedEdits = new Map<string, { absPath: string; relPath: string; content: string }>();
	for (const edit of edits) {
		const { absPath, relPath } = resolveContainedRepoPath(dir, edit.path);
		if (!existsSync(absPath)) {
			throw new SelfEvolutionError('file_not_found', `Cannot edit missing file: ${relPath}`, 404);
		}
		const current = plannedEdits.get(absPath)?.content ?? readFileSync(absPath, 'utf8');
		if (!edit.target || !current.includes(edit.target)) {
			throw new SelfEvolutionError(
				'patch_target_not_found',
				`Exact target text not found in ${relPath}. Re-read the file before patching.`
			);
		}
		const occurrences = current.split(edit.target).length - 1;
		if (occurrences > 1) {
			throw new SelfEvolutionError(
				'patch_target_ambiguous',
				`Target text appears ${occurrences} times in ${relPath}. Include surrounding context so it matches once.`
			);
		}
		plannedEdits.set(absPath, {
			absPath,
			relPath,
			content: current.replace(edit.target, edit.replacement)
		});
	}

	const plannedCreates: Array<{ absPath: string; relPath: string; content: string }> = [];
	for (const file of createFiles) {
		const { absPath, relPath } = resolveContainedRepoPath(dir, file.path);
		if (existsSync(absPath) && !file.overwrite) {
			throw new SelfEvolutionError('file_exists', `File already exists: ${relPath}. Pass overwrite: true or use edits.`);
		}
		// Enforce SPDX license header on new first-party source files
		if (/\.(?:ts|mts|js|mjs|svelte|css)$/u.test(relPath) && !file.content.includes('SPDX-License-Identifier:')) {
			throw new SelfEvolutionError(
				'spdx_header_required',
				`New source file ${relPath} must include SPDX-License-Identifier: MIT header.`
			);
		}
		plannedCreates.push({ absPath, relPath, content: file.content });
	}

	// Stage 2: Commit all validated writes to the isolated worktree
	const modified: string[] = [];
	for (const item of plannedEdits.values()) {
		writeFileSync(item.absPath, item.content, 'utf8');
		if (!modified.includes(item.relPath)) modified.push(item.relPath);
	}
	for (const item of plannedCreates) {
		mkdirSync(dirname(item.absPath), { recursive: true });
		writeFileSync(item.absPath, item.content, 'utf8');
		if (!modified.includes(item.relPath)) modified.push(item.relPath);
	}

	return {
		ok: true as const,
		workspaceSlug: slug,
		branch,
		modifiedFiles: modified
	};
}

export async function diffSelfDevWorkspace(
	input: { workspaceSlug: string; baseRef?: string },
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const { dir, slug } = resolveWorktreeDir(input.workspaceSlug, repoRoot, runtimeEnv, true);
	const baseRef = input.baseRef?.trim() || 'HEAD';
	if (/[^a-zA-Z0-9._/-]/u.test(baseRef) || baseRef.startsWith('-') || baseRef.includes('..')) {
		throw new SelfEvolutionError('invalid_base_ref', `Invalid git ref: ${baseRef}`);
	}
	const [statusRes, statRes, diffRes, logRes] = await Promise.all([
		runBin('git', ['status', '--short'], dir, 10_000),
		runBin('git', ['diff', '--stat', baseRef], dir, 10_000),
		runBin('git', ['diff', baseRef], dir, 15_000),
		runBin('git', ['log', '-n', '10', '--oneline'], dir, 10_000)
	]);
	return {
		ok: true as const,
		workspaceSlug: slug,
		status: statusRes.stdout.trim(),
		diffStat: statRes.stdout.trim(),
		diffPreview: diffRes.stdout.slice(0, 16_000),
		diffTruncated: diffRes.stdout.length > 16_000,
		recentCommits: logRes.stdout.trim().split('\n').filter(Boolean)
	};
}

export async function verifySelfDevWorkspace(
	input: { workspaceSlug: string; runFullUnitSuite?: boolean; testFiles?: string[] },
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const { dir, slug } = resolveWorktreeDir(input.workspaceSlug, repoRoot, runtimeEnv, true);
	const branch = (await runBin('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir, 10_000)).stdout.trim();
	const { headSha, treeHash } = await computeWorkingTreeHash(dir);

	// Discover changed JS/TS/Svelte files across BOTH working tree AND committed branch diff
	const lintFileSet = new Set<string>();
	const porcelain = (await runBin('git', ['status', '--porcelain'], dir, 10_000)).stdout.split('\n');
	for (const line of porcelain) {
		const p = line.slice(3).trim();
		if (/\.(?:ts|mts|js|mjs|svelte)$/u.test(p) && existsSync(join(dir, p))) lintFileSet.add(p);
	}
	for (const baseCandidate of ['origin/dev', 'dev', 'HEAD~1']) {
		try {
			const mb = (await runBin('git', ['merge-base', baseCandidate, 'HEAD'], dir, 8_000)).stdout.trim();
			if (mb && mb !== headSha) {
				const committed = (await runBin('git', ['diff', '--name-only', `${mb}..HEAD`], dir, 10_000)).stdout.split('\n');
				for (const p of committed.map((s) => s.trim())) {
					if (/\.(?:ts|mts|js|mjs|svelte)$/u.test(p) && existsSync(join(dir, p))) lintFileSet.add(p);
				}
				break;
			}
		} catch {
			// try next base candidate
		}
	}
	const changedRaw = [...lintFileSet];

	const runGate = async (bin: string, args: string[], timeoutMs = 180_000) => {
		try {
			const res = await runBin(bin, args, dir, timeoutMs);
			return { ok: true, summary: (res.stdout || res.stderr || 'ok').trim().split('\n').slice(-4).join(' | ').slice(0, 400) };
		} catch (err) {
			const e = err as { stdout?: string; stderr?: string; message?: string };
			const detail = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`.trim();
			return { ok: false, summary: detail.split('\n').slice(-8).join(' | ').slice(0, 500) };
		}
	};

	// Gate 1: svelte-check + worker tsc
	const checkGate = await runGate('pnpm', ['run', 'check'], 180_000);
	// Gate 2: eslint on changed files
	const eslintGate =
		changedRaw.length > 0
			? await runGate('pnpm', ['exec', 'eslint', ...changedRaw], 90_000)
			: { ok: true, summary: 'No changed JS/TS/Svelte files to lint.' };
	// Gate 3: design token ratchet
	const designGate = await runGate('pnpm', ['run', 'design:tokens'], 45_000);
	// Gate 4: SPDX license gate
	const licenseGate = await runGate('pnpm', ['run', 'license:check'], 45_000);
	// Gate 5: vitest (targeted testFiles OR full unit suite)
	let testScope: string;
	let testGate: { ok: boolean; summary: string };
	if (input.runFullUnitSuite) {
		testScope = 'full_unit_suite';
		testGate = await runGate('pnpm', ['run', 'test:unit'], 240_000);
	} else if (input.testFiles?.length) {
		const safeTests = input.testFiles.map((tf) => resolveContainedRepoPath(dir, tf).relPath);
		testScope = safeTests.join(', ');
		testGate = await runGate('pnpm', ['exec', 'vitest', 'run', ...safeTests], 180_000);
	} else {
		testScope = 'catalog-intelligence-and-autopilot.test.ts';
		testGate = await runGate('pnpm', ['exec', 'vitest', 'run', 'tests/unit/catalog-intelligence-and-autopilot.test.ts'], 120_000);
	}

	const passed = checkGate.ok && eslintGate.ok && designGate.ok && licenseGate.ok && testGate.ok;
	const receipt: SelfDevVerificationReceipt = {
		slug: slug!,
		branch,
		headSha,
		treeHash,
		verifiedAt: new Date().toISOString(),
		passed,
		gates: {
			check: checkGate,
			eslint: eslintGate,
			designTokens: designGate,
			license: licenseGate,
			tests: { ...testGate, scope: testScope }
		}
	};

	const state = readSelfDevState(runtimeEnv);
	state.verifications[slug!] = receipt;
	saveSelfDevState(state, runtimeEnv);

	return { ok: true as const, passed, receipt };
}

export async function commitSelfDevWorkspace(
	input: { workspaceSlug: string; message: string },
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const { dir, slug } = resolveWorktreeDir(input.workspaceSlug, repoRoot, runtimeEnv, true);
	const branch = (await runBin('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir, 10_000)).stdout.trim();
	if (PROTECTED_BRANCHES.has(branch)) {
		throw new SelfEvolutionError('protected_branch_refused', `Cannot commit directly to ${branch}.`, 403);
	}
	const message = input.message.trim();
	if (!message || message.length > 300) {
		throw new SelfEvolutionError('invalid_commit_message', 'Commit message must be 1–300 characters.');
	}

	const preCommitTree = await computeWorkingTreeHash(dir);
	if (!preCommitTree.dirty) {
		throw new SelfEvolutionError('nothing_to_commit', 'No uncommitted changes in Co-Drive worktree.');
	}

	const state = readSelfDevState(runtimeEnv);
	const priorVer = state.verifications[slug!];
	const wasVerifiedPreCommit = Boolean(priorVer?.passed && priorVer.treeHash === preCommitTree.treeHash);

	await runBin('git', ['add', '-A'], dir, 15_000);
	await runBin('git', ['commit', '-m', message], dir, 20_000);
	const postCommit = await computeWorkingTreeHash(dir);

	// Carry forward verification receipt to the exact committed HEAD when working tree was already verified!
	if (wasVerifiedPreCommit && priorVer) {
		state.verifications[slug!] = {
			...priorVer,
			headSha: postCommit.headSha,
			treeHash: postCommit.treeHash
		};
		saveSelfDevState(state, runtimeEnv);
	}

	return {
		ok: true as const,
		workspaceSlug: slug,
		branch,
		commitSha: postCommit.headSha,
		verifiedForHead: wasVerifiedPreCommit
	};
}

async function assertVerifiedCleanHead(
	slug: string,
	worktreeDir: string,
	runtimeEnv: Record<string, unknown>
): Promise<{ headSha: string; branch: string; receipt: SelfDevVerificationReceipt }> {
	const branch = (await runBin('git', ['rev-parse', '--abbrev-ref', 'HEAD'], worktreeDir, 10_000)).stdout.trim();
	const current = await computeWorkingTreeHash(worktreeDir);
	if (current.dirty) {
		throw new SelfEvolutionError(
			'uncommitted_changes_refused',
			'Commit all changes in the Co-Drive worktree before opening a PR or installing an update.',
			409
		);
	}
	const state = readSelfDevState(runtimeEnv);
	const ver = state.verifications[slug];
	if (!ver?.passed || ver.headSha !== current.headSha || ver.treeHash !== current.treeHash) {
		throw new SelfEvolutionError(
			'verification_required',
			`HEAD ${current.headSha.slice(0, 10)} has not passed studio_dev_verify. Run studio_dev_verify before opening a PR or installing.`,
			412
		);
	}
	return { headSha: current.headSha, branch, receipt: ver };
}

export async function openSelfDevPullRequest(
	input: { workspaceSlug: string; title: string; body: string; baseBranch?: string; draft?: boolean },
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const { dir, slug } = resolveWorktreeDir(input.workspaceSlug, repoRoot, runtimeEnv, true);
	const { headSha, branch, receipt } = await assertVerifiedCleanHead(slug!, dir, runtimeEnv);
	const baseBranch = input.baseBranch?.trim() || 'dev';
	if (/[^a-zA-Z0-9._/-]/u.test(baseBranch)) {
		throw new SelfEvolutionError('invalid_base_branch', `Invalid base branch: ${baseBranch}`);
	}

	// Push branch to origin
	await runBin('git', ['push', '-u', 'origin', branch], dir, 60_000);

	// Check if a PR already exists for this branch
	try {
		const existing = await runBin('gh', ['pr', 'view', branch, '--json', 'url,number,title,state'], dir, 15_000);
		const parsed = JSON.parse(existing.stdout) as { url?: string; number?: number; title?: string; state?: string };
		if (parsed.url && parsed.state === 'OPEN') {
			const state = readSelfDevState(runtimeEnv);
			state.pullRequests[slug!] = {
				url: parsed.url,
				number: parsed.number ?? null,
				openedAt: new Date().toISOString(),
				headSha
			};
			saveSelfDevState(state, runtimeEnv);
			return {
				ok: true as const,
				updatedExisting: true,
				prUrl: parsed.url,
				prNumber: parsed.number ?? null,
				branch,
				headSha
			};
		}
	} catch {
		// No existing PR — create a new one
	}

	const verificationSection = [
		'',
		'## Co-Drive Self-Evolution Verification Evidence',
		`- **Branch:** \`${branch}\` (\`${headSha.slice(0, 10)}\`)`,
		`- **Verified At:** ${receipt.verifiedAt}`,
		`- **Type Check (\`pnpm run check\`):** ${receipt.gates.check.ok ? 'PASS' : 'FAIL'}`,
		`- **ESLint:** ${receipt.gates.eslint.ok ? 'PASS' : 'FAIL'}`,
		`- **Design Token Gate:** ${receipt.gates.designTokens.ok ? 'PASS' : 'FAIL'}`,
		`- **License Gate:** ${receipt.gates.license.ok ? 'PASS' : 'FAIL'}`,
		`- **Tests (${receipt.gates.tests.scope}):** ${receipt.gates.tests.ok ? 'PASS' : 'FAIL'}`
	].join('\n');

	const fullBody = `${input.body.trim()}\n${verificationSection}\n`;
	const ghArgs = ['pr', 'create', '--base', baseBranch, '--head', branch, '--title', input.title.trim(), '--body', fullBody];
	if (input.draft) ghArgs.push('--draft');
	const created = await runBin('gh', ghArgs, dir, 30_000);
	const prUrl = created.stdout.trim().split('\n').pop()?.trim() ?? '';
	const prNumMatch = prUrl.match(/\/pull\/(\d+)/u);
	const prNumber = prNumMatch ? Number(prNumMatch[1]) : null;

	const state = readSelfDevState(runtimeEnv);
	state.pullRequests[slug!] = { url: prUrl, number: prNumber, openedAt: new Date().toISOString(), headSha };
	saveSelfDevState(state, runtimeEnv);

	return {
		ok: true as const,
		updatedExisting: false,
		prUrl,
		prNumber,
		branch,
		headSha
	};
}

export async function launchSelfUpdateInstall(
	input: { workspaceSlug: string; dryRun?: boolean },
	runtimeEnv: Record<string, unknown> = { ...process.env }
) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const { dir, slug } = resolveWorktreeDir(input.workspaceSlug, repoRoot, runtimeEnv, true);
	const { headSha, branch, receipt } = await assertVerifiedCleanHead(slug!, dir, runtimeEnv);
	const isLinux = process.platform === 'linux';
	const signingWorkspace = resolveSigningWorkspaceRoot(repoRoot, runtimeEnv);
	if (!isLinux && !signingWorkspace) {
		throw new SelfEvolutionError(
			'desktop_signer_unavailable',
			'Canonical desktop signer (OZZYDEV_WORKSPACE_ROOT/nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs) not found.',
			412
		);
	}
	const handoffScript = join(repoRoot, 'scripts', 'self-update-handoff.mjs');
	if (!existsSync(handoffScript)) {
		throw new SelfEvolutionError(
			'updater_script_missing',
			'scripts/self-update-handoff.mjs is missing in the Studio repository.',
			412
		);
	}

	const appDest = isLinux
		? join(homedir(), '.local', 'share', 'showrunner-mediastudio')
		: '/Applications/Showrunner-MediaStudio.app';
	const statusFile = selfDevInstallStatusPath(runtimeEnv);
	const jobId = `selfupd-${Date.now()}`;
	if (input.dryRun) {
		return {
			ok: true as const,
			dryRun: true,
			jobId,
			slug,
			branch,
			headSha,
			appDest,
			signingWorkspace,
			verifiedAt: receipt.verifiedAt,
			statusFile
		};
	}

	const detachedNode = resolveDetachedNodeBin();
	const handoffArgs = [
		handoffScript,
		'--mode',
		'install',
		'--worktree',
		dir,
		'--appDest',
		appDest,
		'--statusFile',
		statusFile,
		'--jobId',
		jobId,
		'--slug',
		slug!,
		'--branch',
		branch,
		'--commitSha',
		headSha
	];
	if (signingWorkspace) {
		handoffArgs.push('--signingWorkspace', signingWorkspace);
	}
	const child = spawn(detachedNode, handoffArgs, {
		cwd: dir,
		detached: true,
		stdio: 'ignore',
		env: buildDevToolEnv(signingWorkspace ? { OZZYDEV_WORKSPACE_ROOT: signingWorkspace } : {})
	});
	child.unref();

	return {
		ok: true as const,
		dryRun: false,
		jobId,
		slug,
		branch,
		headSha,
		statusFile,
		message: isLinux
			? 'Detached self-update launched for Linux / Omarchy. Studio will pre-build and verify before stopping, snapshot the current install, install the new bundle, relaunch, and auto-rollback if health check fails.'
			: 'Detached self-update launched. Studio will pre-build and verify before stopping, install & sign the new bundle with automatic backup, relaunch, and auto-rollback if health check fails.'
	};
}

export async function launchSelfUpdateRollback(runtimeEnv: Record<string, unknown> = { ...process.env }) {
	const repoRoot = resolveStudioRepoRoot(runtimeEnv);
	const handoffScript = join(repoRoot, 'scripts', 'self-update-handoff.mjs');
	if (!existsSync(handoffScript)) {
		throw new SelfEvolutionError('updater_script_missing', 'scripts/self-update-handoff.mjs not found.', 412);
	}
	const isLinux = process.platform === 'linux';
	const appDest = isLinux
		? join(homedir(), '.local', 'share', 'showrunner-mediastudio')
		: '/Applications/Showrunner-MediaStudio.app';
	const statusFile = selfDevInstallStatusPath(runtimeEnv);
	const jobId = `selfrb-${Date.now()}`;
	const detachedNode = resolveDetachedNodeBin();
	const child = spawn(
		detachedNode,
		[
			handoffScript,
			'--mode',
			'rollback',
			'--worktree',
			repoRoot,
			'--appDest',
			appDest,
			'--statusFile',
			statusFile,
			'--jobId',
			jobId
		],
		{ cwd: repoRoot, detached: true, stdio: 'ignore', env: buildDevToolEnv() }
	);
	child.unref();
	return {
		ok: true as const,
		jobId,
		statusFile,
		message: isLinux
			? `Detached rollback launched. Restoring most recent ${appDest}.backup-* bundle and relaunching.`
			: 'Detached rollback launched. Restoring most recent /Applications/Showrunner-MediaStudio.app.backup-* bundle and relaunching.'
	};
}
