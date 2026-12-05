// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Shared human-readable byte/capacity formatters for Studio UI components.

export function formatBytes(bytes: number | null | undefined, emptyFallback = '—'): string {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
		return emptyFallback;
	}
	const tb = 1024 ** 4;
	const gb = 1024 ** 3;
	const mb = 1024 ** 2;
	if (bytes >= tb) return `${(bytes / tb).toFixed(1)} TB`;
	if (bytes >= gb) return `${(bytes / gb).toFixed(1)} GB`;
	if (bytes === 0) return emptyFallback === '' ? '' : '0 MB';
	return `${Math.max(1, Math.round(bytes / mb))} MB`;
}
