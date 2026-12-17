// SPDX-License-Identifier: MIT

export type SplitSheetCreditRole = 'primary' | 'collaborator' | 'featured';

export interface VerifiedShowrunnerIdentity {
	actorId: string;
	email: string;
	did: string;
	tenantRef: string;
	displayName?: string;
	verification: {
		source: 'ocme-showrunner-membership';
		bindingId: string;
		verifiedAt: string;
	};
}

export type ShowrunnerIdentityState =
	| { status: 'resolved'; identity: VerifiedShowrunnerIdentity }
	| {
			status: 'unavailable';
			code:
				| 'showrunner_authentication_required'
				| 'showrunner_identity_binding_unavailable'
				| 'showrunner_identity_binding_invalid'
				| 'showrunner_identity_mismatch';
	  };

export type SplitSheetIdentityErrorCode =
	| 'showrunner_identity_required'
	| 'showrunner_identity_mismatch'
	| 'creator_identity_required'
	| 'creator_identity_unverified'
	| 'creator_identity_mismatch';

export class SplitSheetIdentityError extends Error {
	constructor(
		readonly code: SplitSheetIdentityErrorCode,
		message: string
	) {
		super(message);
		this.name = 'SplitSheetIdentityError';
	}
}

export interface SplitSheetCreditItem {
	creatorIdentityEvidence?: VerifiedCreatorIdentityEvidence;
	creatorEmail: string;
	creatorName?: string;
	creatorDid?: string | null;
	showcaseHref?: string | null;
	percentage: number;
	role: SplitSheetCreditRole;
}

export interface VerifiedCreatorIdentityEvidence {
	status: 'verified';
	source: 'ocme-registry-binding';
	bindingId: string;
	subjectDid: string;
	email: string;
	verifiedAt: string;
}

export interface ShowrunnerContentItem {
	splitSheetId?: string;
	contentDid: string;
	mediaDid: string;
	title: string;
	description?: string;
	creatorName: string;
	creatorEmail: string;
	creatorDid: string;
	creatorIdentityEvidence?: VerifiedCreatorIdentityEvidence;
	durationSeconds: number;
	genre: string;
	format: string;
	status: 'draft' | 'pending_review' | 'approved' | 'rejected' | 'published';
	assignedTo?: string | null;
	flaggedReason?: string | null;
	thumbnailUrl?: string | null;
	previewUrl?: string | null;
	sourceFilePath?: string | null;
	splitSheet?: {
		allocations: SplitSheetCreditItem[];
	};
	sourceId?: string;
	sourceType?: 'showrunner' | 'ocmeco';
	sourceName?: string;
	sourceBaseUrl?: string;
	tags?: string[];
	originApp?: string | null;
	surfaceClass?: string | null;
	brandedMediaDid?: string | null;
	assignmentStatus?: string | null;
	downloadPolicy?: 'showrunner' | 'public_showcase' | 'owner' | 'needs_showrunner_grant';
	createdAt: string;
}

export interface ShowrunnerTeamMember {
	id: string;
	email: string;
	name: string;
	role: 'showrunner' | 'director' | 'editor' | 'curator' | 'reviewer';
	assignedCount: number;
	status: 'active' | 'away';
	avatarUrl?: string;
}

export interface ShowrunnerDownloadQueueItem {
	id: string;
	contentDid: string;
	mediaDid: string;
	title: string;
	description?: string;
	creatorName: string;
	kind: 'original' | 'branded' | 'preview' | 'metadata_bundle';
	status: 'pending' | 'downloading' | 'completed' | 'failed';
	progressPercent: number;
	localPath?: string;
	byteLength?: number;
	sha256?: string;
	errorMessage?: string;
}

export interface ShowrunnerUploadQueueItem {
	id: string;
	filePath: string;
	title: string;
	description?: string;
	creatorName: string;
	creatorEmail: string;
	genre: string;
	format: string;
	status: 'staged' | 'analyzing' | 'cleared' | 'uploading' | 'finalized' | 'failed';
	progressPercent: number;
	sha256?: string;
	durationSeconds?: number;
	splitSheet?: {
		allocations: SplitSheetCreditItem[];
	};
	errorMessage?: string;
}

export interface ShowrunnerOneClickPackageParams {
	projectId: string;
	title: string;
	genre?: string;
	smartMixMode: 'broadcast-prime' | 'fast-teaser' | 'ambient-flow' | 'premiere-showcase';
	encoder?: 'software-h264' | 'mac-hardware-h264' | 'prores';
	loudnessNormalize?: boolean;
	targetLufs?: number;
	aspectRatio?: '16:9' | '9:16' | '1:1';
	reframeMode?: 'center-crop' | 'fit-pad';
	stationBugEnabled?: boolean;
	splitSheetMode?: 'pro-rata-duration' | 'equal-shares' | 'showrunner-curator-split';
	autoPublishRic?: boolean;
}

export interface ShowrunnerOneClickPackageResult {
	compilationId: string;
	receiptId: string;
	status: 'completed' | 'published';
	degraded?: boolean;
	degradationReason?: string;
	renderArtifactUri?: string;
	renderByteLength?: number;
	renderSha256?: string;
	encoderUsed: string;
	durationSeconds: number;
	splitSheet: {
		allocations: SplitSheetCreditItem[];
		totalAllocatedPercentage: number;
		isBalanced: boolean;
	};
	didDocuments: RegistryDidDocuments;
	publishedAt?: string;
}

/**
 * Automatically computes normalized split sheet allocations for a compilation.
 *
 * Rules:
 * 1. Allocations sum to exactly 100%.
 * 2. Deduplicates contributing creators across multiple segments by creatorDid / creatorEmail.
 * 3. Pro-rata mode weights creator shares by total duration of their clips.
 * 4. Equal mode divides shares equally among distinct contributing creators.
 * 5. If showrunnerFeePercent > 0, the Showrunner receives that share as 'primary',
 *    and remaining percentage is distributed to contributors as 'collaborator'.
 */
export function computeCompilationSplitSheet(
	segments: Array<{
		creatorDid?: string | null;
		durationSeconds: number;
		title?: string;
		creatorName?: string;
		creatorEmail?: string;
		creatorIdentityEvidence?: VerifiedCreatorIdentityEvidence;
		splitSheetId?: string;
		splitSheet?: ShowrunnerContentItem['splitSheet'];
	}>,
	options: {
		showrunnerIdentity?: VerifiedShowrunnerIdentity;
		showrunnerFeePercent?: number;
		mode?: 'pro-rata' | 'equal';
	} = {}
): {
	allocations: SplitSheetCreditItem[];
	isBalanced: boolean;
	totalPercentage: number;
	totalAllocatedPercentage: number;
	showrunnerIdentity: VerifiedShowrunnerIdentity;
} {
	const showrunnerIdentity = normalizeShowrunnerIdentity(options.showrunnerIdentity);
	if (segments.length === 0) {
		return {
			allocations: [
				{
					creatorEmail: showrunnerIdentity.email,
					...(showrunnerIdentity.displayName
						? { creatorName: showrunnerIdentity.displayName }
						: {}),
					creatorDid: showrunnerIdentity.did,
					percentage: 100,
					role: 'primary'
				}
			],
			isBalanced: true,
			totalPercentage: 100,
			totalAllocatedPercentage: 100,
			showrunnerIdentity
		};
	}

	const hasSourceCredits = segments.some((row) => row.splitSheetId || row.splitSheet);
	const showrunnerFee = Math.max(0, Math.min(100, options.showrunnerFeePercent ?? 10));
	const distributablePercent = 100 - showrunnerFee;
	const mode = options.mode ?? 'pro-rata';

	// Group duration and metadata by canonical creator identity. Email is a
	// required Registry split-sheet coordinate; it must never be fabricated
	// from a DID or array position.
	const creatorsMap = new Map<
		string,
		{
			did: string | null;
			name: string;
			email: string;
			totalDuration: number;
		}
	>();
	const creatorKeyByDid = new Map<string, string>();
	const creatorKeyByEmail = new Map<string, string>();

	let grandTotalDuration = 0;
	const contributors = segments.flatMap((segment) => {
		if (!Number.isFinite(segment.durationSeconds) || segment.durationSeconds <= 0) {
			throw new SplitSheetIdentityError('creator_identity_required', 'A measured duration is required for every clip.');
		}
		if (!segment.splitSheetId && !segment.splitSheet) return [segment];
		const source = segment.splitSheet?.allocations;
		if (!source?.length || !segment.splitSheetId || source.some((row) =>
			row.creatorIdentityEvidence?.bindingId !== segment.splitSheetId ||
			!Number.isFinite(row.percentage) || row.percentage <= 0 ||
			Math.abs(row.percentage * 100 - Math.round(row.percentage * 100)) > 1e-7
		) || source.reduce((sum, row) => sum + Math.round(row.percentage * 100), 0) !== 10_000) {
			throw new SplitSheetIdentityError('creator_identity_unverified', 'Resolve the complete Registry split for ' + (segment.title || 'this clip'));
		}
		return source.map((row) => ({
			...row, title: segment.title, durationSeconds: segment.durationSeconds * row.percentage / 100
		}));
	});
	for (const segment of contributors) {
		const duration = segment.durationSeconds;
		grandTotalDuration += duration;
		const did = segment.creatorDid?.trim() || null;
		const email = normalizeRequiredEmail(segment.creatorEmail, segment.title);
		assertVerifiedCreatorIdentity(segment.creatorIdentityEvidence, did, email, segment.title);
		const didKey = did ? creatorKeyByDid.get(did) : undefined;
		const emailKey = creatorKeyByEmail.get(email);
		if (didKey && emailKey && didKey !== emailKey) {
			throw new SplitSheetIdentityError(
				'creator_identity_mismatch',
				`Creator DID and email resolve to different contributors for ${segment.title ?? email}`
			);
		}
		const key = didKey ?? emailKey ?? did ?? email;

		const existing = creatorsMap.get(key);
		if (existing) {
			if (existing.email !== email || (existing.did && did && existing.did !== did)) {
				throw new SplitSheetIdentityError(
					'creator_identity_mismatch',
					`Conflicting creator identity for ${segment.title ?? email}`
				);
			}
			if (!existing.did && did) existing.did = did;
			existing.totalDuration += duration;
		} else {
			creatorsMap.set(key, {
				did,
				name: segment.creatorName?.trim() || 'Contributing Artist',
				email,
				totalDuration: duration
			});
		}
		creatorKeyByEmail.set(email, key);
		if (did) creatorKeyByDid.set(did, key);
	}

	const uniqueCreators = Array.from(creatorsMap.values());
	const allocations: SplitSheetCreditItem[] = [];

	if (showrunnerFee > 0) {
		allocations.push({
			creatorEmail: showrunnerIdentity.email,
			...(showrunnerIdentity.displayName ? { creatorName: showrunnerIdentity.displayName } : {}),
			creatorDid: showrunnerIdentity.did,
			percentage: showrunnerFee,
			role: 'primary'
		});
	}

	if (uniqueCreators.length === 0) {
		if (allocations.length > 0) {
			allocations[0].percentage = 100;
		}
		return {
			allocations,
			isBalanced: true,
			totalPercentage: 100,
			totalAllocatedPercentage: 100,
			showrunnerIdentity
		};
	}

	// Largest-Remainder (Hamilton) Method to guarantee exact 100% sum
	const n = uniqueCreators.length;
	// Preserve basis-point precision on registered works. A 1% floor distorts small rights shares.
	const scale = hasSourceCredits ? 100 : 1;
	const units = Math.round(distributablePercent * scale);
	const atLeastOne = !hasSourceCredits && units >= n;
	const pool = atLeastOne ? units - n : units;

	const rawShares = uniqueCreators.map((creator, i) => {
		const ratio =
			mode === 'equal' ? 1 / n : creator.totalDuration / grandTotalDuration;
		const exact = ratio * pool;
		const floor = Math.floor(exact);
		return {
			creator,
			index: i,
			ratio,
			exact,
			floor,
			remainder: exact - floor,
			allocated: (atLeastOne ? 1 : 0) + floor
		};
	});

	const allocatedSum = rawShares.reduce((s, r) => s + r.allocated, 0);
	const deficit = units - allocatedSum;

	if (deficit > 0) {
		// Distribute remainder +1 to highest fractional parts
		const sorted = [...rawShares].sort((a, b) => b.remainder - a.remainder);
		for (let i = 0; i < deficit && i < sorted.length; i++) {
			sorted[i].allocated += 1;
		}
	} else if (deficit < 0) {
		const sorted = [...rawShares].sort((a, b) => a.remainder - b.remainder);
		for (let i = 0; i < Math.abs(deficit) && i < sorted.length; i++) {
			if (sorted[i].allocated > 1) {
				sorted[i].allocated -= 1;
			}
		}
	}

	for (const item of rawShares) {
		allocations.push({
			creatorEmail: item.creator.email,
			creatorName: item.creator.name,
			creatorDid: item.creator.did,
			percentage: item.allocated / scale,
			role: 'collaborator'
		});
	}

	// Final verification and absorption of any leftover rounding on largest allocation
	const intermediateSum = Math.round(allocations.reduce((sum, a) => sum + a.percentage, 0) * 100) / 100;
	if (intermediateSum !== 100 && allocations.length > 0) {
		const diff = 100 - intermediateSum;
		let maxIdx = 0;
		for (let i = 1; i < allocations.length; i++) {
			if (allocations[i].percentage > allocations[maxIdx].percentage) {
				maxIdx = i;
			}
		}
		allocations[maxIdx].percentage += diff;
	}

	const finalSum = Math.round(allocations.reduce((sum, a) => sum + a.percentage, 0) * 100) / 100;

	return {
		allocations,
		isBalanced: finalSum === 100,
		totalPercentage: finalSum,
		totalAllocatedPercentage: finalSum,
		showrunnerIdentity
	};
}

function normalizeRequiredEmail(value: string | undefined, title?: string): string {
	const email = value?.trim().toLowerCase() ?? '';
	if (!email || !email.includes('@')) {
		throw new SplitSheetIdentityError(
			'creator_identity_required',
			`Creator email is required for ${title?.trim() || 'every compilation segment'}`
		);
	}
	return email;
}

function assertVerifiedCreatorIdentity(
	evidence: VerifiedCreatorIdentityEvidence | undefined,
	did: string | null,
	email: string,
	title?: string
): void {
	if (
		!evidence ||
		evidence.status !== 'verified' ||
		evidence.source !== 'ocme-registry-binding' ||
		!evidence.bindingId.trim() ||
		!Number.isFinite(Date.parse(evidence.verifiedAt))
	) {
		throw new SplitSheetIdentityError(
			'creator_identity_unverified',
			`Authoritative OCME creator identity evidence is required for ${title?.trim() || email}`
		);
	}
	if (!did || evidence.subjectDid.trim() !== did || evidence.email.trim().toLowerCase() !== email) {
		throw new SplitSheetIdentityError(
			'creator_identity_mismatch',
			`Creator identity evidence does not match the declared DID and email for ${title?.trim() || email}`
		);
	}
}

function normalizeShowrunnerIdentity(
	identity: VerifiedShowrunnerIdentity | undefined
): VerifiedShowrunnerIdentity {
	const actorId = identity?.actorId.trim() ?? '';
	const email = identity?.email.trim().toLowerCase() ?? '';
	const did = identity?.did.trim() ?? '';
	const tenantRef = identity?.tenantRef.trim() ?? '';
	const bindingId = identity?.verification.bindingId.trim() ?? '';
	const verifiedAt = identity?.verification.verifiedAt.trim() ?? '';
	if (
		!actorId ||
		!email ||
		!email.includes('@') ||
		!did.startsWith('did:') ||
		!tenantRef ||
		!bindingId ||
		!Number.isFinite(Date.parse(verifiedAt)) ||
		!identity ||
		identity.verification.source !== 'ocme-showrunner-membership'
	) {
		throw new SplitSheetIdentityError(
			'showrunner_identity_required',
			'An authoritative OCME Showrunner membership binding is required to compute a split sheet'
		);
	}
	return {
		actorId,
		email,
		did,
		tenantRef,
		...(identity.displayName?.trim() ? { displayName: identity.displayName.trim() } : {}),
		verification: {
			source: 'ocme-showrunner-membership',
			bindingId,
			verifiedAt
		}
	};
}

export type RegistryDidDocuments = {
	status: 'registry_did_unresolved';
	code: 'registry_did_unresolved';
};

export function mintCompilationDidDocuments(
	compilationId: string,
	title: string,
	options: {
		registryDomain?: string;
		sha256?: string;
	} = {}
): RegistryDidDocuments {
	void compilationId;
	void title;
	void options;
	return {
		status: 'registry_did_unresolved',
		code: 'registry_did_unresolved'
	};
}
