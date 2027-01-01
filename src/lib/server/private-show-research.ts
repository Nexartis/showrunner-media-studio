// SPDX-License-Identifier: MIT
/** Local SIGNAL selection. No filesystem access, Registry query, publication or network transport. */
import type {
	ResearchClaimRecord,
	SignalArticle,
	SignalEditorialTask,
	ShowBroadcastLink
} from '../../../packages/signal-core/src/types';
import { buildRegisteredTrackList } from '../../../scripts/dj-sets-delivery-package.mjs';

type Occurrence = {
	position: number;
	contentDid: string;
	mediaDid: string;
	durationSeconds: number;
};

type Cue = Occurrence & {
	cueId: string;
	segmentIndex: number;
	programmeOrder: number;
	order: number;
	startFrame: number;
	frameCount: number;
	sourceStartFrame: number | null;
};

type Transfer = 'local_only' | 'operators_only';

/** Caller must classify selected records independently of article approval or verification. */
export interface SignalResearchInput {
	link: Pick<ShowBroadcastLink, 'issueNumber' | 'compId'>;
	tasks: (Pick<SignalEditorialTask, 'id' | 'issueNumber' | 'sourceDocSlug' | 'currentArticleId'> & {
		article: Pick<SignalArticle, 'id' | 'taskId' | 'revision' | 'status' | 'approvedAt'> | null;
	})[];
	claims: {
		record: ResearchClaimRecord;
		classification: Transfer;
		sourceClassifications: ReadonlyMap<string, Transfer>;
	}[];
	compiler: {
		compId: string;
		plan: {
			digest: string;
			fps: number;
			segments: {
				id: string;
				kind: string;
				startFrame: number;
				frameCount: number;
				sourceStartFrame?: number;
			}[];
			premiereClipIds: string[];
		};
		masterSha256: string;
		catalog: { items: { id: string; sha256?: string }[] };
		corrections: { revision: number; entries: Record<string, { sha256?: string }> };
	};
	/** Local mapping retained with the exact reviewed grant. Never copied into the snapshot. */
	review: {
		grantId: string;
		compId: string;
		issueNumber: number;
		cues: Cue[];
		selection: {
			taskId: string;
			articleId: string;
			articleRevision: number;
			claimId: string;
			claimRef: string;
			segmentIndex: number;
			sources: { sourceId: string; sourceRef: string }[];
		}[];
	};
}

/** Structural subset of the independent wire guard's trusted input. */
interface Authority {
	current: {
		planDigest: string;
		correctionsRevision: number;
		masterSha256: string;
		frozenLineup: Occurrence[];
	};
	grant: { release: { grantId: string; reviewedAt: string } };
}

function unique<T>(items: T[], match: (item: T) => boolean): T | null {
	const matches = items.filter(match);
	return matches.length === 1 ? matches[0]! : null;
}

function localId(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

// SIGNAL approval timestamps are written with Date.toISOString().
function timestamp(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length === 24 &&
		Number.isFinite(Date.parse(value)) &&
		new Date(value).toISOString() === value
	);
}

function frameRange(start: number, count: number): boolean {
	return (
		Number.isSafeInteger(start) &&
		start >= 0 &&
		Number.isSafeInteger(count) &&
		count > 0 &&
		Number.isSafeInteger(start + count)
	);
}

function matchesCues(
	{ compiler, review }: SignalResearchInput,
	current: Authority['current'],
	/** Independently resolved by Registry for precisely this signed item, when needed. */
	resolutions: Occurrence[]
): boolean {
	const { plan, catalog, corrections } = compiler;
	if (
		plan.digest !== current.planDigest ||
		corrections.revision !== current.correctionsRevision ||
		compiler.masterSha256 !== current.masterSha256 ||
		!review.cues.length ||
		review.cues.length > 512 ||
		review.cues.length !== current.frozenLineup.length ||
		new Set(catalog.items.map((item) => item.id)).size !== catalog.items.length
	)
		return false;

	const { entries, omitted, timecodedProgramme } = buildRegisteredTrackList(
		plan,
		catalog,
		corrections.entries
	);
	// A clip omitted from registration changes the alignment. Hold for a fresh review.
	if (omitted.length || entries.length !== review.cues.length) return false;
	let index = 0;
	let resolved = 0;
	for (const [segmentIndex, segment] of plan.segments.entries()) {
		if (
			!frameRange(segment.startFrame, segment.frameCount) ||
			(segment.sourceStartFrame !== undefined &&
				!frameRange(segment.sourceStartFrame, segment.frameCount))
		)
			return false;
		if (segment.kind !== 'clip') continue;
		const entry = entries[index];
		const cue = review.cues[index];
		const frozen = current.frozenLineup[index];
		const programme = timecodedProgramme[segmentIndex];
		if (
			!cue ||
			!frozen ||
			!entry ||
			!programme ||
			!localId(segment.id) ||
			cue.segmentIndex !== segmentIndex ||
			cue.cueId !== segment.id ||
			cue.programmeOrder !== programme.order ||
			cue.programmeOrder !== entry.programmeOrder ||
			cue.order !== entry.order ||
			entry.order !== index + 1 ||
			cue.position !== index ||
			frozen.position !== index ||
			!frameRange(cue.startFrame, cue.frameCount) ||
			cue.startFrame !== entry.startFrame ||
			cue.frameCount !== entry.frameCount ||
			cue.sourceStartFrame !== (entry.sourceStartFrame ?? null) ||
			cue.contentDid !== entry.contentDid ||
			cue.contentDid !== frozen.contentDid ||
			cue.durationSeconds !== Math.max(1, Math.round(entry.durationSeconds)) ||
			cue.durationSeconds !== frozen.durationSeconds ||
			cue.mediaDid !== frozen.mediaDid
		)
			return false;
		if (entry.mediaDid !== undefined) {
			if (entry.mediaDid !== frozen.mediaDid) return false;
		} else {
			const match = unique(resolutions, (item) => item.position === index);
			if (
				!match ||
				match.contentDid !== frozen.contentDid ||
				match.mediaDid !== frozen.mediaDid ||
				match.durationSeconds !== frozen.durationSeconds
			)
				return false;
			resolved++;
		}
		index++;
	}
	return index === entries.length && resolved === resolutions.length;
}

/**
 * Inject isPrivateShowResearchV1 from the reviewed contract at the composition boundary.
 * The validator checks the full current binding, recipient, release and every approved value.
 * The local compiler and SIGNAL input are never passed to the validator.
 */
export function prepareSignalResearch<A extends Authority, T>(
	input: SignalResearchInput,
	authority: A,
	validate: (value: unknown, authority: A) => value is T,
	resolutions: Occurrence[] = []
): T | null {
	try {
		const { review, compiler, link, tasks, claims } = input;
		const { current, grant } = authority;
		if (
			!localId(review.compId) ||
			review.compId !== compiler.compId ||
			link.compId !== review.compId ||
			!Number.isSafeInteger(review.issueNumber) ||
			review.issueNumber < 1 ||
			link.issueNumber !== review.issueNumber ||
			!localId(review.grantId) ||
			review.grantId !== grant.release.grantId ||
			!timestamp(grant.release.reviewedAt) ||
			!review.selection.length ||
			review.selection.length > 64 ||
			!matchesCues(input, current, resolutions)
		)
			return null;

		const selected = [];
		const seen = new Set<string>();
		for (const choice of review.selection) {
			if (!localId(choice.taskId) || !localId(choice.articleId) || !localId(choice.claimId))
				return null;
			const cue = unique(review.cues, (c) => c.segmentIndex === choice.segmentIndex);
			const task = unique(tasks, (t) => t.id === choice.taskId);
			const article = task?.article;
			const source = unique(claims, (c) => c.record.id === choice.claimId);
			if (
				!cue ||
				!task ||
				task.issueNumber !== review.issueNumber ||
				!article ||
				!localId(task.sourceDocSlug) ||
				task.currentArticleId !== choice.articleId ||
				article.id !== choice.articleId ||
				article.taskId !== task.id ||
				!Number.isSafeInteger(article.revision) ||
				article.revision < 1 ||
				article.revision !== choice.articleRevision ||
				!timestamp(article.approvedAt) ||
				article.approvedAt > grant.release.reviewedAt ||
				(article.status !== 'approved' && article.status !== 'published') ||
				!source ||
				source.classification !== 'operators_only' ||
				source.record.docSlug !== task.sourceDocSlug ||
				source.record.verified !== true ||
				source.record.confidence !== 'verified' ||
				!choice.sources.length ||
				choice.sources.length > 8
			)
				return null;
			const pair = JSON.stringify([choice.claimId, cue.position]);
			if (seen.has(pair)) return null;
			seen.add(pair);

			const evidence = [];
			const citations = new Set<string>();
			for (const { sourceId, sourceRef } of choice.sources) {
				if (!localId(sourceId)) return null;
				const citation = unique(source.record.sources, (item) => item.id === sourceId);
				if (
					!citation ||
					citations.has(sourceId) ||
					source.sourceClassifications.get(sourceId) !== 'operators_only'
				)
					return null;
				citations.add(sourceId);
				const { label, sourceTier, accessedAt } = citation;
				evidence.push({ sourceRef, label, sourceTier, accessedAt });
			}
			selected.push({
				claimRef: choice.claimRef,
				position: cue.position,
				text: source.record.claimText,
				verified: source.record.verified,
				confidence: source.record.confidence,
				evidence
			});
		}

		const candidate = {
			contractVersion: 'private-show-research/v1',
			scope: 'operators_only',
			binding: current,
			release: grant.release,
			claims: selected
		};
		return validate(candidate, authority) === true ? structuredClone(candidate) : null;
	} catch {
		// Malformed local records and compiler exceptions can include sensitive values.
		return null;
	}
}
