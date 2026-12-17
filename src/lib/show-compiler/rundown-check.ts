// SPDX-License-Identifier: MIT
import type { CatalogItem, CompilationPlan } from './client';
import type { ShowrunnerContentItem } from '../showrunner/contracts';

export function rundownCredits(
	plan: CompilationPlan,
	catalog: ReadonlyMap<string, CatalogItem>,
	live: ShowrunnerContentItem[]
) {
	const clips = plan.segments.filter((s) => s.kind === 'clip');
	if (!clips.length || !Number.isFinite(plan.fps) || plan.fps <= 0)
		throw Error('A timed running order is required.');
	return clips.map((s, n) => {
		const item = catalog.get(s.id);
		const rows = live.filter((row) => row.contentDid && row.contentDid === item?.contentDid);
		const row = rows[0];
		if (
			!item?.creatorDid ||
			rows.length !== 1 ||
			row.creatorDid !== item.creatorDid ||
			!row.splitSheetId ||
			row.assignmentStatus === 'unavailable' ||
			(item.splitSheetId && row.splitSheetId !== item.splitSheetId) ||
			!['approved', 'published'].includes(row.status) ||
			!row.splitSheet?.allocations.length
		)
			throw Error(
				'Check clip ' +
					(n + 1) +
					' · approved work, creator or active source allocations unavailable.'
			);
		return { ...row, durationSeconds: s.frameCount / plan.fps };
	});
}
