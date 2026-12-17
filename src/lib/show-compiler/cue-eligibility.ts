// SPDX-License-Identifier: MIT
export function cueBlocker(
	item: { safetyStatus?: string | null; safety?: string | null; durationSeconds?: number | null },
	sentBack = false
): string | null {
	if (sentBack) return 'Sent back for correction';
	if ((item.safetyStatus ?? item.safety)?.toLowerCase() === 'blocked') return 'Blocked by QC';
	if (!Number.isFinite(item.durationSeconds) || (item.durationSeconds ?? 0) <= 0)
		return 'Missing duration';
	return null;
}
