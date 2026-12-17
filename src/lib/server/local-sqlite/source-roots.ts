// SPDX-License-Identifier: MIT
import { isAbsolute, resolve } from 'node:path';

/**
 * Parse the operator-configured intake roots (`MEDIA_STUDIO_SOURCE_ROOTS_JSON`).
 * Roots must be absolute paths; a malformed configuration refuses loudly instead
 * of silently narrowing the containment boundary. The same parser guards the
 * sidecar dev host and the local MCP process so both enforce one boundary.
 */
export function parseSourceRoots(raw: string | undefined): string[] {
	if (!raw) return [];
	let value: unknown;
	try {
		value = JSON.parse(raw) as unknown;
	} catch {
		throw new Error('source_media_roots_invalid');
	}
	if (
		!Array.isArray(value) ||
		value.some((root) => typeof root !== 'string' || !isAbsolute(root) || root.includes('\0'))
	) {
		throw new Error('source_media_roots_invalid');
	}
	return [...new Set(value.map((root) => resolve(root)))];
}
