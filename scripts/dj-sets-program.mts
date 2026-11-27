// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { getProgrammingIndex } from './dj-sets-data-cache.mjs';
import { planCompilationFit, type CompilationFitSegment } from '../src/lib/dj-mix/compilation-fit.ts';

export function isProgramTargetMinutes(minutes: number): boolean {
	return Number.isSafeInteger(minutes * 60 * 30) && minutes >= 30 && minutes % 30 === 0;
}

export type ProgramItem = { id: string; kind: 'clip' | 'bumper' };
export type ProgramMedia = ProgramItem & {
	name: string;
	path: string;
	durationSeconds: number;
	mtimeMs?: number;
	sha256?: string;
	hasAudio?: boolean;
	safety?: string;
};
export type Program = {
	id: string;
	name: string;
	title?: string;
	targetMinutes: number;
	clipIds: string[];
	items?: ProgramItem[];
	rotateBumpers?: boolean;
	premiereChoices?: Record<string, string>;
};
type LegacyShow = {
	index: number;
	segments: CompilationFitSegment[];
	clips?: { name: string; premiere?: boolean }[];
};
export type ProgrammeMedia = {
	bookends: Record<string, { intro: string; end: string; allowIntroCut?: boolean }>;
	premiereIds: string[];
};
export type ProgrammingInputs = {
	catalog: { items: ProgramMedia[]; programmeMedia?: ProgrammeMedia };
	manifest: { comps?: LegacyShow[]; flagged?: { path: string; issues?: string[] }[] } | null;
	metadata: { items?: Record<string, { premiere?: boolean; issues?: string[] }> } | null;
};

const CLOSING_CARDS = [
	['Premiere Night', 'First plays from new worlds', '0x36213F'],
	['Feature Night', 'Transmission complete', '0x1B3349'],
	['Late Night', 'Until the next signal', '0x633024'],
	['Video Night', 'The other side of the screen', '0x24443C'],
	['After Dark', 'Stay a little strange', '0x36395D'],
	['Closing Night', 'See you on the next frequency', '0x453721']
] as const;

export function programItems(comp: Program, legacy: LegacyShow | undefined): ProgramItem[] | undefined {
	if (comp.rotateBumpers) return undefined;
	if (Array.isArray(comp.items)) return comp.items;
	const sources = legacy?.segments.filter((entry) => entry.kind === 'clip' || entry.kind === 'bumper');
	const clips = sources?.filter((entry) => entry.kind === 'clip');
	if (!sources || clips?.length !== comp.clipIds.length ||
		clips.some((entry, index) => entry.id !== comp.clipIds[index])) return undefined;
	return sources.flatMap<ProgramItem>(({ id, kind }) => {
		if (kind === 'clip') return [{ id, kind }];
		if (/^(TheBass|Premier)_Bumper\./iu.test(basename(id))) return [];
		return [{ id, kind: 'bumper' as const }];
	});
}

export function compileProgram(comp: Program, sources: ProgrammingInputs) {
	if (!isProgramTargetMinutes(comp.targetMinutes)) throw new Error('Show length must be in 30-minute increments.');
	const { catalog, metadata } = sources;
	const { byId, fixedIds, bumpers, excluded, knownPremieres, legacyByIndex } = getProgrammingIndex(sources);
	const legacy = legacyByIndex.get(Number(comp.id.slice(5)));
	const production = catalog.programmeMedia;
	const assigned = production?.bookends[comp.id];
	if (production && !assigned) throw new Error(`Missing review video assignments for ${comp.id}.`);
	const requireMedia = (id: string) => {
		const media = byId.get(id);
		if (media?.kind !== 'bumper' || !/^[a-f0-9]{64}$/u.test(media.sha256 ?? '')) {
			throw new Error(`Unverified review video: ${basename(id)}`);
		}
		return media;
	};
	const premiereMedia = production?.premiereIds.map(requireMedia) ?? [];
	if (production && (
		premiereMedia.length !== 3 || new Set(premiereMedia.map(({ id }) => id)).size !== 3
	)) throw new Error('Select three distinct premiere idents.');
	const items = programItems(comp, legacy)?.filter(({ id }) => !fixedIds.has(id));
	const clipIds = items ? items.filter((item) => item.kind === 'clip').map(({ id }) => id) : comp.clipIds;
	if (new Set(clipIds).size !== clipIds.length) throw new Error('A video appears more than once in this show.');
	const clips = clipIds.map((id) => {
		const item = byId.get(id);
		if (item?.kind !== 'clip') throw new Error(`Unknown video: ${basename(id)}`);
		const issue = excluded.get(id)?.[0] ?? metadata?.items?.[id]?.issues?.[0];
		if (issue || (item.safety && !['clear', 'safe', 'ok'].includes(item.safety))) {
			throw new Error(`Video needs review: ${item.name} (${issue ?? item.safety})`);
		}
		return item;
	});
	const premiereIds = new Set(premiereMedia.map(({ id }) => id));
	const premiereBumper = premiereMedia[0] ?? bumpers.find((item) => /^Premier_Bumper\./iu.test(item.name));
	const premiereClipIds = clips.filter((item) =>
		metadata?.items?.[item.id]?.premiere || knownPremieres.has(item.name)).map(({ id }) => id);
	const worldPremiereBumperByClipId = production ? Object.fromEntries(premiereClipIds.map((clipId, index) => {
		const id = comp.premiereChoices?.[clipId] ?? premiereMedia[index % premiereMedia.length].id;
		if (!premiereIds.has(id)) throw new Error(`Unknown premiere ident for ${basename(clipId)}.`);
		return [clipId, id];
	})) : undefined;
	const fit = planCompilationFit({
		targetSeconds: comp.targetMinutes * 60,
		fps: 30,
		clips,
		bumpers: items ? bumpers : bumpers.filter((item) =>
			item === premiereBumper || premiereIds.has(item.id) || (/(bumper|aimvs|aimvc)/iu.test(item.name) &&
				!/TheBass|EndCap|Opening|ViewerDiscretion|Parody|_promo_|sponsor/iu.test(item.name) &&
				item.durationSeconds >= 5 && item.durationSeconds <= 45 &&
				!['blocked', 'needs_review'].includes(item.safety ?? ''))),
		premiereClipIds,
		worldPremiereBumperId: premiereBumper?.id,
		worldPremiereBumperByClipId,
		worldPremiereBumperIds: [...premiereIds],
		...(assigned?.allowIntroCut ? { generatedMaxSeconds: requireMedia(assigned.intro).durationSeconds } : {}),
		broadcast: { showId: comp.id, items }
	});
	const title = comp.title?.trim() || comp.name;
	const theme = CLOSING_CARDS[Number(comp.id.slice(5)) - 1] ?? CLOSING_CARDS[5];
	const segments = fit.segments.map((segment, index) => {
		if (production && segment.kind === 'bumper' && premiereIds.has(segment.id)) {
			const cue = fit.segments.slice(index + 1, index + 3).find(({ kind }) => kind === 'clip');
			if (!cue || worldPremiereBumperByClipId?.[cue.id] !== segment.id) {
				throw new Error('Premiere ident has no matching premiere.');
			}
			return { ...segment, role: 'premiere' as const, premiereClipId: cue.id };
		}
		if (assigned && segment.kind === 'generated') {
			const role = segment.role;
			if (role !== 'intro' && role !== 'end') {
				throw new Error(`Review needs ${segment.durationSeconds.toFixed(3)}s of finished intermission video or an exact playlist re-fit.`);
			}
			const media = requireMedia(assigned[role]);
			const mediaFrames = Math.round(media.durationSeconds * fit.fps);
			const canCut = role === 'intro' && assigned.allowIntroCut && mediaFrames > segment.frameCount;
			if (mediaFrames !== segment.frameCount && !canCut) {
				throw new Error(`Review ${role} is ${(mediaFrames / fit.fps).toFixed(3)}s, but this order requires ${segment.durationSeconds.toFixed(3)}s. Re-fit before review.`);
			}
			return { ...segment, kind: 'bumper' as const, id: media.id };
		}
		if (segment.kind !== 'generated') return segment;
		const card = segment.role === 'end'
			? { heading: theme[0], subheading: theme[1], color: theme[2] }
			: segment.role === 'fill'
				? { heading: 'Intermission', subheading: 'AI Music Video Channel', color: theme[2] }
				: { heading: 'AI Music Video Channel', subheading: theme[0], color: theme[2] };
		return { ...segment, card };
	});
	const editableItems = items?.filter(({ id }) => id !== premiereBumper?.id) ??
		fit.segments.flatMap(({ id, kind }) =>
			(kind === 'clip' || kind === 'bumper') && id !== premiereBumper?.id && !premiereIds.has(id) ? [{ id, kind }] : []);
	const digest = createHash('sha256').update(JSON.stringify({
		compId: comp.id, title, segments, fps: fit.fps, fadeFrames: fit.fadeFrames,
		sources: segments.filter(({ kind }) => kind === 'clip' || kind === 'bumper')
			.map(({ id }) => [id, byId.get(id)?.sha256 ?? byId.get(id)?.mtimeMs])
	})).digest('hex');
	return { ...fit, title, segments,
		...(production ? { generatedSeconds: 0, sourceSeconds: segments
			.filter(({ kind }) => kind === 'bumper' || kind === 'clip')
			.reduce((sum, { frameCount }) => sum + frameCount, 0) / fit.fps } : {}),
		editableItems, premiereBumperId: premiereBumper?.id,
		premiereClipIds, digest,
		...(production ? { productionMedia: true, premiereBumperIds: premiereMedia.map(({ id }) => id) } : {})
	};
}

export type ProgramPlan = ReturnType<typeof compileProgram>;
