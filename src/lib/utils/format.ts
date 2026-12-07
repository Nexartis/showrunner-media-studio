// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Shared human-readable byte/capacity formatters for Studio UI components.

export function formatBytes(bytes: number | null | undefined, emptyFallback = '—'): string {
	if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
		return emptyFallback;
	}
	if (bytes === 0) return emptyFallback === '' ? '' : '0 B';
	const kb = 1024;
	const mb = 1024 ** 2;
	const gb = 1024 ** 3;
	const tb = 1024 ** 4;
	if (bytes >= tb) return `${(bytes / tb).toFixed(1)} TB`;
	if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`;
	if (bytes >= mb) return `${(bytes / mb).toFixed(1)} MB`;
	if (bytes >= kb) return `${(bytes / kb).toFixed(1)} KB`;
	return `${Math.round(bytes)} B`;
}
