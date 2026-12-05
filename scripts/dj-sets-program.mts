// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { clipProgrammingIssue, getProgrammingIndex } from './dj-sets-data-cache.mjs';
import { DJ_SETS_FPS, stationBookends } from './dj-sets-runtime.mjs';
import { planCompilationFit, type CompilationFitSegment } from '../src/lib/dj-mix/compilation-fit.ts';
import type {
	BroadcastTransitionTemplateId,
	CueTransitionSpec
} from '../src/lib/show-compiler/transition-templates.ts';


export type ProgrammingLocation = { compId: string; id: string; startFrame: number | null };
export type ProgrammingIssue = ProgrammingLocation & {
	compIds: string[];
	code: 'source_missing' | 'source_digest_missing' | 'source_provenance_invalid' |
		'station_composite_forbidden' | 'source_window_unreviewed' | 'programming_source_repeated';
	message: string;
	severity?: 'warning';
	previous?: ProgrammingLocation;
};
export type ProgrammingAssetAudit = ProgrammingLocation & {
	kind: string;
	name: string;
	sha256: string | null;
	sourceCuts: ProgrammingSourceCut[];
};
export type ProgrammingAudit = {
	ok: boolean;
	issues: ProgrammingIssue[];
	assets: ProgrammingAssetAudit[];
};
export type ProgrammingPlan = { compId: string; plan: {
	fps: number;
	segments: readonly Omit<CompilationFitSegment, 'role'>[];
}; draft?: Program } | { compId: string; plan: null; draft: Program };

export const isProgrammingBlocker = ({ severity }: ProgrammingIssue) => severity !== 'warning';

export class ProgrammingAuditError extends Error {
	readonly code = 'programming_audit_failed';
	constructor(readonly audit: ProgrammingAudit) {
		super(audit.issues.filter(isProgrammingBlocker).map((issue) => issue.message).join('\n'));
	}
}

function parseProgrammingProvenance(value: unknown): ProgrammingProvenance | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const record = value as Record<string, unknown>;
	if (typeof record.sha256 !== 'string' || !Number.isSafeInteger(record.frameCount) ||
		!Array.isArray(record.sourceCuts) || (record.reviewedWindow !== undefined && typeof record.reviewedWindow !== 'boolean')) return undefined;
	const sourceCuts: ProgrammingSourceCut[] = [];
	for (const value of record.sourceCuts) {
		if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
		const cut = value as Record<string, unknown>;
		if (typeof cut.path !== 'string' || typeof cut.sha256 !== 'string' ||
			typeof cut.sourceStartSeconds !== 'number' || typeof cut.outputFrames !== 'number') return undefined;
		sourceCuts.push({ path: cut.path, sha256: cut.sha256, sourceStartSeconds: cut.sourceStartSeconds, outputFrames: cut.outputFrames });
	}
	return {
		sha256: record.sha256, frameCount: record.frameCount as number, sourceCuts,
		reviewedWindow: record.reviewedWindow as boolean | undefined,
		error: record.error === undefined ? undefined : String(record.error)
	};
}

/** Read-only editorial checks over the exact compiled plans, including hidden derivative cuts. */
export function auditProgramming(plans: readonly ProgrammingPlan[], sources: ProgrammingInputs): ProgrammingAudit {
	const { byId } = getProgrammingIndex(sources);
	const byPath = new Map(sources.catalog.items.map((media) => [media.path, media]));
	const issues: ProgrammingIssue[] = [];
	const assets: ProgrammingAssetAudit[] = [];
	const seen = new Map<string, ProgrammingLocation>();
	const shaPattern = /^[a-f0-9]{64}$/u;
	for (const input of plans) {
		const { compId } = input;
		const fps = input.plan?.fps ?? 30;
		const assigned = input.draft?.explicitStationCues ? null :
			stationBookends(sources.catalog, { id: compId, bookends: input.draft?.bookends });
		const draftItems = input.draft?.items ?? input.draft?.clipIds.map((id) => ({ id, kind: 'clip' as const })) ?? [];
		const auditedSegments = input.plan?.segments ?? [
			...(assigned?.intro ? [{ id: assigned.intro, kind: 'bumper' as const }] : []),
			...draftItems,
			...(assigned?.end ? [{ id: assigned.end, kind: 'bumper' as const }] : [])
		].map((item) => ({ ...item, startFrame: null,
			frameCount: Math.round((byId.get(item.id)?.durationSeconds ?? 0) * fps) }));
		for (const segment of auditedSegments) {
			if (segment.kind !== 'clip' && segment.kind !== 'bumper') continue;
			const location = { compId, id: segment.id, startFrame: segment.startFrame };
			const issue = (code: ProgrammingIssue['code'], message: string) => issues.push({ ...location, compIds: [compId], code, message });
			const media = byId.get(segment.id);
			if (!media) {
				issue('source_missing', 'Source is absent from the catalog: ' + segment.id);
				continue;
			}
			const rawProvenance = sources.provenance?.[segment.id];
			const provenance = parseProgrammingProvenance(rawProvenance);
			const cuts = provenance?.sourceCuts ?? [];
			assets.push({ ...location, kind: segment.kind, name: media.name, sha256: media.sha256 ?? null, sourceCuts: cuts });
			if (!shaPattern.test(media.sha256 ?? '')) issue('source_digest_missing', 'Source digest is missing for ' + media.name);
			const validCuts = Array.isArray(cuts) && cuts.length > 0 && cuts.every((cut) =>
				typeof cut.path === 'string' && cut.path.length > 0 && shaPattern.test(cut.sha256) &&
				Number.isFinite(cut.sourceStartSeconds) && cut.sourceStartSeconds >= 0 &&
				Number.isSafeInteger(cut.outputFrames) && cut.outputFrames > 0);
			const validProvenance = provenance && !provenance.error && validCuts &&
				provenance.sha256 === media.sha256 && Number.isSafeInteger(provenance.frameCount) &&
				provenance.frameCount === cuts.reduce((sum, cut) => sum + cut.outputFrames, 0) &&
				provenance.frameCount === Math.round(media.durationSeconds * fps);
			if (rawProvenance !== undefined && !validProvenance) {
				issue('source_provenance_invalid', 'Derivative source evidence is invalid or stale for ' + media.name);
			}
			if (validCuts && cuts.length > 1) {
				issue('station_composite_forbidden', 'Multiple source cuts are embedded in ' + media.name + '. Use standalone station assets.');
			}
			const approvedSingleWindow = Boolean(validProvenance && cuts.length === 1 && provenance.reviewedWindow === true);
			const playsPrefix = segment.frameCount !== Math.round(media.durationSeconds * fps);
			const trimmedSource = validCuts && cuts.some((cut) => {
				const original = byPath.get(cut.path);
				return cut.sourceStartSeconds !== 0 ||
					(original && Math.round(original.durationSeconds * fps) !== cut.outputFrames);
			});
			if ((playsPrefix || trimmedSource) && (!approvedSingleWindow || playsPrefix)) {
				issue('source_window_unreviewed', 'An unreviewed source interval is used for ' + media.name + '.');
			}
			const keys = new Set<string>();
			if (shaPattern.test(media.sha256 ?? '')) keys.add('sha:' + media.sha256);
			if (validCuts) for (const cut of cuts) keys.add('sha:' + cut.sha256);
			if (shaPattern.test(media.originalSha256 ?? '')) keys.add('sha:' + media.originalSha256);
			if (media.originalPath) {
				const original = byPath.get(media.originalPath);
				if (shaPattern.test(original?.sha256 ?? '')) keys.add('sha:' + original?.sha256);
			}
			if (segment.kind === 'clip' && media.contentDid) keys.add('content:' + media.contentDid);
			const previousLocations = [...keys].map((key) => seen.get(key)).filter((value): value is ProgrammingLocation =>
				value !== undefined && !(segment.kind === 'bumper' && value.id === segment.id));
			const previous = previousLocations[0];
			if (previous) {
				issues.push({ ...location, compIds: [...new Set([compId, ...previousLocations.map((location) => location.compId)])], code: 'programming_source_repeated', severity: 'warning', previous,
					message: media.name + ' repeats source material used in ' + previous.compId +
						(previous.startFrame === null ? ' in its saved order.' : ' at frame ' + previous.startFrame + '.') });
			}
			for (const key of keys) if (!seen.has(key)) seen.set(key, location);
		}
	}
	return { ok: !issues.some(isProgrammingBlocker), issues, assets };
}

export function assertProgramming(plans: readonly ProgrammingPlan[], sources: ProgrammingInputs): ProgrammingAudit {
	const audit = auditProgramming(plans, sources);
	if (!audit.ok) throw new ProgrammingAuditError(audit);
	return audit;
}

export type ProgrammingSourceCut = {
	path: string;
	sha256: string;
	sourceStartSeconds: number;
	outputFrames: number;
	audio?: string;
};
export type ProgrammingProvenance = {
	sha256: string;
	frameCount: number;
	sourceCuts: ProgrammingSourceCut[];
	/** Approval binds this exact derivative hash and its single recorded interval. */
	reviewedWindow?: boolean;
	error?: string;
};

export type ProgramItem = {
	id: string;
	kind: 'clip' | 'bumper';
	role?: 'intro' | 'end' | 'premiere';
	transitionToNext?: CueTransitionSpec;
};
export type ProgramMedia = ProgramItem & {
	name: string;
	path: string;
	durationSeconds: number;
	mtimeMs?: number;
	sha256?: string;
	hasAudio?: boolean;
	safety?: string;
	contentDid?: string;
	originalPath?: string;
	originalSha256?: string;
};
export type Program = {
	id: string;
	name: string;
	title?: string;
	/** Retained for older clients. Runtime comes from the ordered cues. */
	targetMinutes?: number;
	clipIds: string[];
	items?: ProgramItem[];
	explicitStationCues?: boolean;
	rotateBumpers?: boolean;
	premiereChoices?: Record<string, string>;
	bookends?: { intro: string | null; end: string | null };
	defaultTransitionTemplate?: BroadcastTransitionTemplateId;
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
	provenance?: Record<string, unknown>;
	catalog: { items: ProgramMedia[]; programmeMedia?: ProgrammeMedia };
	manifest: { comps?: LegacyShow[]; flagged?: { path: string; issues?: string[] }[] } | null;
	metadata: { items?: Record<string, { premiere?: boolean; issues?: string[] }> } | null;
};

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
	const { catalog, metadata } = sources;
	const index = getProgrammingIndex(sources);
	const { byId, fixedIds, bumpers, knownPremieres, legacyByIndex } = index;
	const legacy = legacyByIndex.get(Number(comp.id.slice(5)));
	const production = catalog.programmeMedia;
	const explicit = comp.explicitStationCues === true;
	const defaults = explicit ? null : stationBookends(catalog, comp);
	const assigned = defaults && {
		intro: comp.items?.some(({ id }) => id === defaults.intro) ? null : defaults.intro,
		end: comp.items?.some(({ id }) => id === defaults.end) ? null : defaults.end
	};
	if (production && !explicit && !assigned) throw new Error(`Missing review video assignments for ${comp.id}.`);
	const requireMedia = (id: string) => {
		const media = byId.get(id);
		if (media?.kind !== 'bumper' || !/^[a-f0-9]{64}$/u.test(media.sha256 ?? '')) {
			throw new Error(`Unverified review video: ${basename(id)}`);
		}
		return media;
	};
	const premiereMedia = production?.premiereIds.map(requireMedia) ?? [];
	if (production && (
		premiereMedia.length < 1 || new Set(premiereMedia.map(({ id }) => id)).size !== premiereMedia.length
	)) throw new Error('Select distinct premiere idents for the programme.');
	let items: ProgramItem[] | undefined = explicit ? comp.items ?? [] : comp.rotateBumpers ? undefined :
		comp.items ?? (programItems(comp, legacy) ?? comp.clipIds.map((id) => ({ id, kind: 'clip' as const })))
			.filter(({ id }) => !fixedIds.has(id) && id !== assigned?.intro && id !== assigned?.end);
	const clipIds = items ? items.filter((item) => item.kind === 'clip').map(({ id }) => id) : comp.clipIds;
	const clips = clipIds.map((id) => {
		const item = byId.get(id);
		if (item?.kind !== 'clip') throw new Error(`Unknown video: ${basename(id)}`);
		const issue = clipProgrammingIssue(sources, id, index);
		if (issue || (item.safety && !['clear', 'safe', 'ok'].includes(item.safety))) {
			throw new Error(`Video needs review: ${item.name} (${issue ?? item.safety})`);
		}
		return item;
	});
	const premiereIds = new Set(premiereMedia.map(({ id }) => id));
	const premiereBumper = premiereMedia[0] ?? bumpers.find((item) => /^Premier_Bumper\./iu.test(item.name));
	const premiereClipIds = clips.filter((item) =>
		metadata?.items?.[item.id]?.premiere || knownPremieres.has(item.name)).map(({ id }) => id);
	const manualPremieres = new Set((items ?? []).flatMap(({ id }, index) =>
		premiereIds.has(id) && items?.[index + 1]?.kind === 'clip' ? [items[index + 1].id] : []));
	const autoPremiereClips = explicit ? [] : premiereClipIds.filter((id) => !manualPremieres.has(id));
	const worldPremiereBumperByClipId = production ? Object.fromEntries(premiereClipIds.map((clipId, index) => {
		const id = comp.premiereChoices?.[clipId] ?? premiereMedia[index % premiereMedia.length].id;
		if (!premiereIds.has(id)) throw new Error(`Unknown premiere ident for ${basename(clipId)}.`);
		return [clipId, id];
	})) : undefined;
	const rotationPool = bumpers.filter((item) =>
		item === premiereBumper || premiereIds.has(item.id) || (/(bumper|aimvs|aimvc)/iu.test(item.name) &&
			!/TheBass|EndCap|Opening|ViewerDiscretion|Parody|_promo_|sponsor/iu.test(item.name) &&
			item.durationSeconds >= 5 && item.durationSeconds <= 45 &&
			!['blocked', 'needs_review'].includes(item.safety ?? '')));
	if (explicit && comp.rotateBumpers && items && clips.length) {
		const rotated = planCompilationFit({ fps: DJ_SETS_FPS, clips, bumpers: rotationPool,
			worldPremiereBumperIds: [...premiereIds], broadcast: { showId: comp.id } });
		const insertAfter = new Map<number, ProgramItem>();
		let clipIndex = -1;
		for (const cue of rotated.segments) {
			if (cue.kind === 'clip') clipIndex += 1;
			if (cue.kind === 'bumper' && clipIndex >= 0) insertAfter.set(clipIndex, { id: cue.id, kind: 'bumper' });
		}
		clipIndex = -1;
		items = items.filter((item) => item.kind === 'clip' || item.role).flatMap((item) => {
			const interlude = item.kind === 'clip' ? insertAfter.get(++clipIndex) : undefined;
			return interlude ? [item, interlude] : [item];
		});
	}
	const extraBumpers = (items ?? []).flatMap(({ id, kind }) =>
		kind === 'bumper' && fixedIds.has(id) && !premiereIds.has(id) && byId.has(id) ? [byId.get(id)!] : []);
	const fit = planCompilationFit({
		fps: DJ_SETS_FPS,
		clips,
		bumpers: items ? [...bumpers, ...extraBumpers] : rotationPool,
		...(comp.defaultTransitionTemplate ? { defaultTransitionTemplate: comp.defaultTransitionTemplate } : {}),
		premiereClipIds: autoPremiereClips,
		worldPremiereBumperId: premiereBumper?.id,
		worldPremiereBumperByClipId,
		worldPremiereBumperIds: [...premiereIds],
		broadcast: { showId: comp.id, items, allowAuthoredStationCues: explicit || Boolean(comp.items), ...(assigned ? {
			bookends: {
				...(assigned.intro ? { intro: requireMedia(assigned.intro) } : {}),
				...(assigned.end ? { end: requireMedia(assigned.end) } : {})
			}
		} : {}) }
	});
	const title = comp.title?.trim() || comp.name;
	let authoredIndex = 0;
	const segments = fit.segments.map((segment, index) => {
		if (segment.kind === 'pause' || segment.kind === 'generated') return segment;
		if (explicit) {
			const item = items?.[authoredIndex++];
			if (!item?.role) return segment;
			if (item.role === 'premiere') {
				const next = items?.[authoredIndex];
				return { ...segment, role: item.role, ...(next?.kind === 'clip' ? { premiereClipId: next.id } : {}) };
			}
			const { kind, id, ...timing } = segment;
			return { kind, id, role: item.role, ...timing };
		}
		if (production && segment.kind === 'bumper' && premiereIds.has(segment.id)) {
			const cue = fit.segments.slice(index + 1, index + 3).find(({ kind }) => kind === 'clip');
			return { ...segment, role: 'premiere' as const, ...(cue ? { premiereClipId: cue.id } : {}) };
		}
		return segment;
	});
	const editableItems = items ??
		fit.segments.flatMap(({ id, kind, role }) =>
			(kind === 'clip' || kind === 'bumper') && role !== 'intro' && role !== 'end' &&
				id !== premiereBumper?.id && !premiereIds.has(id) ? [{ id, kind }] : []);
	const digest = createHash('sha256').update(JSON.stringify({
		clock: 'programmed-order-v1', compId: comp.id, title, segments, fps: fit.fps, fadeFrames: fit.fadeFrames,
		sources: segments.filter(({ kind }) => kind === 'clip' || kind === 'bumper')
			.map(({ id }) => [id, byId.get(id)?.sha256 ?? byId.get(id)?.mtimeMs])
	})).digest('hex');
	return { ...fit, title, segments,
		editableItems, premiereBumperId: premiereBumper?.id,
		premiereClipIds, digest,
		...(explicit ? { explicitStationCues: true } : {}),
		...(production ? { productionMedia: true, premiereBumperIds: premiereMedia.map(({ id }) => id) } : {})
	};
}

export type ProgramPlan = ReturnType<typeof compileProgram>;
