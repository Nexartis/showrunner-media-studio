// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

export type SplitSheetCreditRole = 'primary' | 'collaborator' | 'featured';

export interface SplitSheetCreditItem {
	creatorEmail: string;
	creatorName?: string;
	creatorDid?: string | null;
	showcaseHref?: string | null;
	percentage: number;
	role: SplitSheetCreditRole;
}

export interface ShowrunnerContentItem {
	contentDid: string;
	mediaDid: string;
	title: string;
	creatorName: string;
	creatorEmail: string;
	creatorDid: string;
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
	stationBugEnabled?: boolean;
	splitSheetMode?: 'pro-rata-duration' | 'equal-shares' | 'showrunner-curator-split';
	autoPublishRic?: boolean;
}

export interface ShowrunnerOneClickPackageResult {
	compilationId: string;
	receiptId: string;
	status: 'completed' | 'published';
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
	didDocuments: {
		contentDid: string;
		mediaDid: string;
		splitsheetDid: string;
		scid: string;
	};
	publishedAt: string;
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
	}>,
	options: {
		showrunnerEmail?: string;
		showrunnerName?: string;
		showrunnerDid?: string;
		showrunnerFeePercent?: number;
		mode?: 'pro-rata' | 'equal';
	} = {}
): {
	allocations: SplitSheetCreditItem[];
	isBalanced: boolean;
	totalPercentage: number;
	totalAllocatedPercentage: number;
} {
	if (segments.length === 0) {
		const showrunnerEmail = options.showrunnerEmail || 'showrunner@musicvideoshow.ai';
		return {
			allocations: [
				{
					creatorEmail: showrunnerEmail,
					creatorName: options.showrunnerName || 'The Showrunner',
					creatorDid: options.showrunnerDid || null,
					percentage: 100,
					role: 'primary'
				}
			],
			isBalanced: true,
			totalPercentage: 100,
			totalAllocatedPercentage: 100
		};
	}

	const showrunnerFee = Math.max(0, Math.min(100, options.showrunnerFeePercent ?? 10));
	const distributablePercent = 100 - showrunnerFee;
	const mode = options.mode ?? 'pro-rata';

	// Group duration and metadata by creator identifier
	const creatorsMap = new Map<
		string,
		{
			did: string | null;
			name: string;
			email: string;
			totalDuration: number;
		}
	>();

	let grandTotalDuration = 0;
	for (const segment of segments) {
		const duration = Math.max(0.1, segment.durationSeconds);
		grandTotalDuration += duration;

		const key =
			segment.creatorDid?.trim() ||
			segment.creatorEmail?.trim() ||
			segment.creatorName?.trim() ||
			'unknown-creator';

		const existing = creatorsMap.get(key);
		if (existing) {
			existing.totalDuration += duration;
		} else {
			creatorsMap.set(key, {
				did: segment.creatorDid?.trim() || null,
				name: segment.creatorName?.trim() || 'Contributing Artist',
				email:
					segment.creatorEmail?.trim() ||
					(segment.creatorDid?.startsWith('did:webvh:')
						? `${segment.creatorDid.split(':').pop()}@creators.ocme.org`
						: `creator-${creatorsMap.size + 1}@creators.ocme.org`),
				totalDuration: duration
			});
		}
	}

	const uniqueCreators = Array.from(creatorsMap.values());
	const allocations: SplitSheetCreditItem[] = [];

	if (showrunnerFee > 0) {
		allocations.push({
			creatorEmail: options.showrunnerEmail || 'showrunner@musicvideoshow.ai',
			creatorName: options.showrunnerName || 'The Showrunner',
			creatorDid: options.showrunnerDid || 'did:webvh:prod.ocmeregistry.com:showrunner:aimvs-prime',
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
			totalAllocatedPercentage: 100
		};
	}

	let runningTotal = showrunnerFee;
	uniqueCreators.forEach((creator, idx) => {
		const isLast = idx === uniqueCreators.length - 1;
		let share: number;

		if (isLast) {
			// Absorb rounding residue on the last contributor so sum is exactly 100%
			share = Math.max(1, 100 - runningTotal);
		} else if (mode === 'equal') {
			share = Math.round(distributablePercent / uniqueCreators.length);
		} else {
			// Pro-rata based on duration
			const ratio = creator.totalDuration / Math.max(0.1, grandTotalDuration);
			share = Math.round(distributablePercent * ratio);
		}

		runningTotal += share;
		allocations.push({
			creatorEmail: creator.email,
			creatorName: creator.name,
			creatorDid: creator.did,
			percentage: share,
			role: 'collaborator'
		});
	});

	// Guarantee exact 100% sum
	const totalSum = allocations.reduce((sum, a) => sum + a.percentage, 0);
	if (totalSum !== 100 && allocations.length > 0) {
		const diff = 100 - totalSum;
		const targetIndex = allocations.length - 1;
		allocations[targetIndex].percentage = Math.max(1, allocations[targetIndex].percentage + diff);
	}

	const finalSum = allocations.reduce((sum, a) => sum + a.percentage, 0);

	return {
		allocations,
		isBalanced: finalSum === 100,
		totalPercentage: finalSum,
		totalAllocatedPercentage: finalSum
	};
}

/**
 * Mints canonical W3C did:webvh identifiers and document references for a compilation.
 */
export function mintCompilationDidDocuments(
	compilationId: string,
	title: string,
	options: {
		registryDomain?: string;
		sha256?: string;
	} = {}
): {
	contentDid: string;
	mediaDid: string;
	splitsheetDid: string;
	scid: string;
	registryDomain: string;
} {
	const registryDomain = options.registryDomain || 'prod.ocmeregistry.com';
	const scid = options.sha256 ? options.sha256.slice(0, 16) : compilationId.slice(0, 16).replace(/[^a-z0-9]/gi, '0');
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '') || 'compilation-master';

	return {
		contentDid: `did:webvh:${scid}:${registryDomain}:content:${slug}`,
		mediaDid: `did:webvh:${scid}:${registryDomain}:media:${slug}`,
		splitsheetDid: `did:webvh:${scid}:${registryDomain}:splitsheet:${slug}`,
		scid,
		registryDomain
	};
}
