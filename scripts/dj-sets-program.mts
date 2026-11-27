// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { getProgrammingIndex } from './dj-sets-data-cache.mjs';
import { planCompilationFit, type CompilationFitSegment } from '../src/lib/dj-mix/compilation-fit.ts';


export type ProgrammingLocation = { compId: string; id: string; startFrame: number | null };
export type ProgrammingIssue = ProgrammingLocation & {
	compIds: string[];
	code: 'source_missing' | 'source_digest_missing' | 'source_provenance_invalid' |
		'station_composite_forbidden' | 'source_window_unreviewed' | 'programming_source_repeated';
	message: string;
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
	segments: readonly CompilationFitSegment[];
}; draft?: Program } | { compId: string; plan: null; draft: Program };

export class ProgrammingAuditError extends Error {
	readonly code = 'programming_audit_failed';
	constructor(readonly audit: ProgrammingAudit) {
		super(audit.issues.map((issue) => issue.message).join('\n'));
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
		const assigned = input.draft?.bookends ?? sources.catalog.programmeMedia?.bookends[compId];
		const draftItems = input.draft?.items ?? input.draft?.clipIds.map((id) => ({ id, kind: 'clip' as const })) ?? [];
		const auditedSegments = input.plan?.segments ?? [
			...(assigned ? [{ id: assigned.intro, kind: 'bumper' as const }] : []),
			...draftItems,
			...(assigned ? [{ id: assigned.end, kind: 'bumper' as const }] : [])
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
			const previousLocations = [...keys].map((key) => seen.get(key)).filter((value): value is ProgrammingLocation => Boolean(value));
			const previous = previousLocations[0];
			if (previous) {
				issues.push({ ...location, compIds: [...new Set([compId, ...previousLocations.map((location) => location.compId)])], code: 'programming_source_repeated', previous,
					message: media.name + ' repeats source material used in ' + previous.compId +
						(previous.startFrame === null ? ' in its saved order.' : ' at frame ' + previous.startFrame + '.') });
			}
			for (const key of keys) if (!seen.has(key)) seen.set(key, location);
		}
	}
	return { ok: issues.length === 0, issues, assets };
}

export function assertProgramming(plans: readonly ProgrammingPlan[], sources: ProgrammingInputs): ProgrammingAudit {
	const audit = auditProgramming(plans, sources);
	if (!audit.ok) throw new ProgrammingAuditError(audit);
	return audit;
}

export function isProgramTargetMinutes(minutes: number): boolean {
	return Number.isSafeInteger(minutes * 60 * 30) && minutes >= 30 && minutes % 30 === 0;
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

export type ProgramItem = { id: string; kind: 'clip' | 'bumper' };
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
	targetMinutes: number;
	clipIds: string[];
	items?: ProgramItem[];
	rotateBumpers?: boolean;
	premiereChoices?: Record<string, string>;
	bookends?: { intro: string; end: string };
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
	const assigned: { intro: string; end: string; allowIntroCut?: boolean } | undefined = comp.bookends ?? production?.bookends[comp.id];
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
		premiereMedia.length < 1 || new Set(premiereMedia.map(({ id }) => id)).size !== premiereMedia.length
	)) throw new Error('Select distinct premiere idents for the programme.');
	if (comp.items?.some(({ id }) => fixedIds.has(id) || id === assigned?.intro || id === assigned?.end)) {
		throw new Error('programming_reserved_station_item: bookends and reserved premiere idents cannot be silently removed from an explicit order.');
	}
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
		broadcast: { showId: comp.id, items, ...(comp.bookends ? {
			introSeconds: requireMedia(comp.bookends.intro).durationSeconds,
			endSeconds: requireMedia(comp.bookends.end).durationSeconds
		} : {}) }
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
				throw Object.assign(new Error(`Review needs ${segment.durationSeconds.toFixed(3)}s of finished intermission video or an exact playlist re-fit.`), {
					code: 'programming_clock_gap',
					detail: { missingFrames: segment.frameCount, fps: fit.fps, targetFrames: fit.targetFrames }
				});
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
