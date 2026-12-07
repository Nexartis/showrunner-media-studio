// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { StudioProjectKind } from '$lib/local/contracts';

const LABELS: Record<StudioProjectKind, string> = {
	bumper: 'Bumper',
	micro_drama: 'Micro-drama'
};

/** Display label for a project kind — never the raw enum value. */
export function projectKindLabel(kind: string | undefined | null): string {
	if (kind === 'bumper' || kind === 'micro_drama') return LABELS[kind];
	return kind ? kind.replaceAll('_', ' ') : 'Unspecified';
}
