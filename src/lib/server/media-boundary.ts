/**
 * SPDX-License-Identifier: MIT
 *
 * Media containment boundary — the SINGLE definition of which files the local
 * sidecar may read from or write to.
 *
 * Why this exists: the stream and render routes previously each hand-rolled
 * their own root list, and both had drifted into a test harness. The stream
 * route allowed `resolve(process.cwd(), '..')` — the entire cubicle — so
 * `?path=musicvideoshow-media-studio/.env` was streamable as `video/mp4`. The
 * render route wrote every master into
 * `_WORKSPACE-DOCS/aimvs-test-run-20260917/compilation-live`, a directory named
 * after a single test run. One module, one boundary, no drift.
 *
 * Boundary = the operator-configured intake roots (`MEDIA_STUDIO_SOURCE_ROOTS_JSON`,
 * parsed by the same refusing parser the sidecar and MCP use) + the artifact
 * root + the app's own static/uploads + the OS temp dir. The repository and the
 * workspace root are deliberately NOT roots.
 */

import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { parseSourceRoots } from './local-sqlite/source-roots.ts';
import { resolveDesktopIntakeRoot } from './local-showrunner-session.ts';
import { getEnabledStorageLocationsForRole } from './storage-locations.ts';

export const ARTIFACT_ROOT_ENV = 'MEDIA_STUDIO_ARTIFACT_ROOT';
export const SOURCE_ROOTS_ENV = 'MEDIA_STUDIO_SOURCE_ROOTS_JSON';

/** Product default — never a dated test-run scratch directory. */
export const DEFAULT_ARTIFACT_SUBPATH = '.media-studio/artifacts';

export function resolveArtifactRoot(runtime: Record<string, unknown> = {}): string {
	const configured = runtime[ARTIFACT_ROOT_ENV];
	if (typeof configured === 'string' && configured.trim().length > 0 && isAbsolute(configured)) {
		return resolve(configured);
	}
	return resolve(process.cwd(), DEFAULT_ARTIFACT_SUBPATH);
}

/**
 * Names that are never media, wherever they sit. Defence in depth: the root
 * list already excludes the repo, but a configured intake root pointed at a
 * checkout must still not serve its secrets.
 */
const FORBIDDEN_SEGMENTS = new Set([
	'.git',
	'.ozzydev',
	'.serena',
	'.svelte-kit',
	'.wrangler',
	'node_modules',
	// Credential stores: a configured intake root pointed at a home directory
	// must never serve these, wherever they sit inside it.
	'.npmrc',
	'.netrc',
	'.git-credentials',
	'.aws',
	'.ssh',
	'.docker',
	'.kube'
]);

const FORBIDDEN_SECRET_FILES = new Set([
	'agent-os-token',
	'agent-os-backend.json',
	'showrunner-connection.json',
	'signal-config.json',
	'providers.json'
]);

export function hasForbiddenShape(canonical: string): string | null {
	const segments = canonical.split(/[/\\]+/);
	for (let index = 0; index < segments.length; index += 1) {
		const segment = segments[index]!;
		// APFS/HFS+ are case-insensitive by default: `.GIT` resolves to `.git`,
		// so the forbidden check must never depend on the on-disk casing.
		const lower = segment.toLowerCase();
		if (FORBIDDEN_SEGMENTS.has(lower)) return `forbidden_segment:${segment}`;
		if (FORBIDDEN_SECRET_FILES.has(lower)) return `forbidden_secret_file:${segment}`;
		// GCloud credentials live under `.config/gcloud`; `.config` alone is a
		// legitimate media-adjacent directory, so match the pair.
		if (lower === '.config' && segments[index + 1]?.toLowerCase() === 'gcloud') {
			return `forbidden_segment:${segment}/${segments[index + 1]}`;
		}
		if (lower === '.env' || lower.startsWith('.env.')) return 'forbidden_env_file';
		if (lower.endsWith('.pem') || lower.endsWith('.key')) return 'forbidden_key_file';
		if (lower === 'id_rsa' || lower === 'id_ed25519') return 'forbidden_private_key';
		if (
			lower.endsWith('.sqlite') ||
			lower.endsWith('.sqlite3') ||
			lower.endsWith('.db') ||
			lower.endsWith('.db-wal') ||
			lower.endsWith('.db-shm')
		) {
			return 'forbidden_database';
		}
	}
	return null;
}

export interface MediaRoots {
	artifactRoot: string;
	roots: string[];
}

/**
 * Resolve the write root and the read roots for this runtime.
 *
 * `parseSourceRoots` throws `source_media_roots_invalid` on a malformed
 * configuration. That refusal is intentional and must propagate: silently
 * narrowing the boundary would hide an operator misconfiguration, and silently
 * widening it is the bug this module exists to prevent.
 */
export function resolveMediaRoots(runtime: Record<string, unknown> = {}): MediaRoots {
	const artifactRoot = resolveArtifactRoot(runtime);
	const configuredRaw = runtime[SOURCE_ROOTS_ENV];
	const configured = parseSourceRoots(
		typeof configuredRaw === 'string' ? configuredRaw : undefined
	);

	const desktopIntakeRoot = resolveDesktopIntakeRoot();
	const roots = new Set<string>([
		...configured,
		desktopIntakeRoot,
		artifactRoot,
		resolve(process.cwd(), 'static'),
		resolve(process.cwd(), 'showrunner-uploads'),
		resolve(tmpdir())
	]);
	// The incoming & desktop intake roots hold downloaded/admitted sources for
	// Label Review and Curation; both must be readable by the same boundary.
	for (const key of ['MEDIA_STUDIO_INCOMING_ROOT', 'MEDIA_STUDIO_INTAKE_ROOT'] as const) {
		const dir = runtime[key];
		if (typeof dir === 'string' && dir.trim().length > 0) {
			roots.add(resolve(dir));
		}
	}
	// Admit enabled user-configured `media_library` storage locations (external USB, NAS, custom folders)
	// using kernel mount-table verification so sleeping SMB mounts never stall stream requests.
	try {
		for (const loc of getEnabledStorageLocationsForRole('media_library')) {
			if (loc.path) roots.add(resolve(loc.path));
		}
	} catch {
		// Never break media boundary resolution if storage config is unreadable
	}
	try {
		roots.add(realpathSync(tmpdir()));
	} catch {
		// tmpdir always exists; a resolution failure is not a reason to fail open.
	}

	return { artifactRoot, roots: [...roots] };
}

export type ContainmentVerdict =
	{ allowed: true; canonical: string } | { allowed: false; reason: string };

/**
 * Resolve a path to its real location when it exists, otherwise to its
 * absolute form.
 *
 * Both sides of every comparison MUST go through this. On macOS `/var` is a
 * symlink to `/private/var`, so comparing a canonicalised candidate against a
 * raw root reported every legitimate file as `outside_media_roots`.
 */
function canonicalize(target: string): string {
	const absolute = resolve(target);
	try {
		return realpathSync(absolute);
	} catch {
		return absolute;
	}
}

/** macOS SMB can expose decomposed filenames once the last write handle closes.
 * Match the final component only. Callers still check the canonical path. */
export function existingMediaFilename(path: string): string {
	if (!process.env.MEDIA_STUDIO_WORKING_STORAGE || existsSync(path)) return path;
	const name = basename(path);
	for (const form of ['NFD', 'NFC'] as const) {
		const normalized = name.normalize(form);
		if (name === normalized) continue;
		const sibling = join(dirname(path), normalized);
		if (existsSync(sibling)) return sibling;
	}
	return path;
}

/**
 * Resolve a path against the nearest existing ancestor's realpath so symlinked
 * parent directories are canonicalized even when the target leaf does not exist.
 */
function canonicalizeWithExistingAncestor(target: string): string {
	const absolute = resolve(target);
	if (existsSync(absolute)) return canonicalize(absolute);
	const trailing: string[] = [];
	let current = absolute;
	while (!existsSync(current)) {
		const parent = dirname(current);
		if (parent === current) break;
		trailing.unshift(basename(current));
		current = parent;
	}
	const canonicalAncestor = existsSync(current) ? canonicalize(current) : current;
	return trailing.length > 0 ? join(canonicalAncestor, ...trailing) : canonicalAncestor;
}

/**
 * Check whether a candidate path (existing or non-existent) lies inside at least
 * one configured media root and carries no forbidden path segments/filenames.
 * Resolving the nearest existing ancestor prevents symlinked-directory escapes
 * and avoids leaking file existence outside the boundary or for forbidden paths.
 */
export function isPathWithinMediaBoundary(candidatePath: string, roots: string[]): boolean {
	const resolvedTarget = canonicalizeWithExistingAncestor(
		existingMediaFilename(resolve(candidatePath))
	);
	if (hasForbiddenShape(resolvedTarget)) return false;
	for (const root of roots) {
		const rel = relative(canonicalize(root), resolvedTarget);
		if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
			return true;
		}
	}
	return false;
}

/**
 * Decide whether a request may touch `candidatePath`.
 *
 * Symlink-aware: both the candidate and every root are canonicalised before
 * comparison, so a symlink inside an allowed root cannot be used to escape it,
 * and a root reached through a symlinked parent still matches.
 */
export function checkContainment(candidatePath: string, roots: string[]): ContainmentVerdict {
	const absolute = existingMediaFilename(resolve(candidatePath));
	if (!existsSync(absolute)) return { allowed: false, reason: 'file_not_found' };

	const canonical = canonicalize(absolute);

	const forbidden = hasForbiddenShape(canonical);
	if (forbidden) return { allowed: false, reason: forbidden };

	for (const root of roots) {
		const rel = relative(canonicalize(root), canonical);
		if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
			return { allowed: true, canonical };
		}
	}
	return { allowed: false, reason: 'outside_media_roots' };
}
