// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

interface ErrorShape {
	message?: string;
	error?: { message?: string };
	error_class?: string;
}

export function errorMessage(
	value: unknown,
	fallback = 'The action did not complete.'
): string {
	if (!value || typeof value !== 'object') return fallback;
	const candidate = value as ErrorShape;
	return candidate.error?.message ?? candidate.message ?? candidate.error_class ?? fallback;
}

export function formatDuration(seconds: number | null | undefined): string {
	if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
	const total = Math.max(0, Math.round(seconds));
	const mins = Math.floor(total / 60);
	const secs = total % 60;
	return `${mins}:${String(secs).padStart(2, '0')}`;
}
