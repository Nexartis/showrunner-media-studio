// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Server-side Clip Generation service wiring @nexartis/media-generation
// (absorbed ClipSmith layer) into AIMVS Media Studio.

import { join } from 'node:path';
import {
	CLIP_MODELS,
	ROUTING,
	createCastStore,
	createPairStore,
	createSpendLedger,
	planRender,
	routeJob,
	type CastInput,
	type ContinuityPairInput,
	type Intent,
	type ShotSpec
} from '../../../packages/media-generation/src/index.ts';

export function resolveClipGenerationDataDir(overrideDir?: string): string {
	return (
		overrideDir ??
		process.env.MEDIA_STUDIO_CLIP_GEN_DIR ??
		join(process.cwd(), '.media-studio', 'clip-generation')
	);
}

export function getClipGenerationCatalogSummary() {
	const liveCount = CLIP_MODELS.filter((m) => m.status === 'live').length;
	const plannedCount = CLIP_MODELS.length - liveCount;
	return {
		models: CLIP_MODELS,
		liveCount,
		plannedCount,
		routing: ROUTING
	};
}

export function planClipGenerationBatch(
	input: {
		shots?: ShotSpec[];
		onlyLive?: boolean;
		defaultIntent?: Intent;
	},
	opts?: { dataDir?: string; ceilingUsd?: number }
) {
	const planned = planRender(input.shots ?? []);
	if (!planned.ok) {
		return planned;
	}

	const ledger = createSpendLedger(resolveClipGenerationDataDir(opts?.dataDir), {
		ceilingUsd: opts?.ceilingUsd
	});

	const routedShots = planned.shots.map((shot) => {
		const decision = routeJob({
			intent: shot.intent ?? input.defaultIntent,
			modelId: shot.modelId,
			durationSec: shot.duration ?? 5,
			onlyLive: input.onlyLive
		});
		return {
			...shot,
			modelId: decision.modelId,
			routingReason: decision.reason,
			estimate: decision.estimate
		};
	});

	const estimatedUsd = Number(
		routedShots.reduce((sum, s) => sum + s.estimate.usd, 0).toFixed(4)
	);
	const spentTodayUsd = ledger.spentToday();
	const ceilingUsd = ledger.ceiling();
	const withinCeiling = spentTodayUsd + estimatedUsd <= ceilingUsd;

	return {
		ok: true as const,
		shots: routedShots,
		estimatedUsd,
		spentTodayUsd,
		ceilingUsd,
		withinCeiling
	};
}

export function createClipGenerationStores(dataDir?: string) {
	const root = resolveClipGenerationDataDir(dataDir);
	return {
		root,
		cast: createCastStore(root),
		pairs: createPairStore(root),
		spend: createSpendLedger(root)
	};
}

export type { CastInput, ContinuityPairInput, ShotSpec, Intent };
