// SPDX-License-Identifier: MIT
import type { PublishMetadata, UploadMetadata } from './contracts/ric-types';

export interface RicUploadCompletion {
	contentDid: string;
	isDuplicate?: boolean;
	fileHash?: string;
	storageKey?: string;
	[key: string]: unknown;
}

export interface RicPublishCompletion {
	contentDid: string;
	mediaDid?: string;
	status?: string;
	publishTruth?: unknown;
	degraded?: boolean;
	degradedReasons?: readonly string[];
	retryAdvice?: unknown;
}

export interface RicUploadPipelinePort {
	start(
		file: File,
		metadata: UploadMetadata
	): {
		complete: Promise<RicUploadCompletion>;
		pause?(): void;
		resume?(): void;
		cancel?(): Promise<void> | void;
	};
	publish(contentDid: string, metadata: PublishMetadata): Promise<RicPublishCompletion>;
}

export interface BumperRegistrationPort {
	register(input: {
		contentDid: string;
		mediaDid?: string;
		showrunnerDid: string;
		sourceSiteDid?: string;
		surfaceClass: 'team_asset';
		genre: 'bumper';
	}): Promise<{ status: number; receiptId?: string }>;
}

export class RicBumperHandoffError extends Error {
	constructor(
		readonly code:
			| 'ric_upload_missing_content_did'
			| 'ric_publish_missing_content_did'
			| 'ric_projection_refused',
		message: string
	) {
		super(message);
		this.name = 'RicBumperHandoffError';
	}
}

export interface BumperHandoffInput {
	file: File;
	title: string;
	description?: string;
	durationSeconds?: number;
	width?: number;
	height?: number;
	derivedFrom?: string;
	creatorEmail: string;
	creatorName: string;
	showrunnerDid: string;
	sourceSiteDid?: string;
}

export function buildBumperUploadMetadata(input: BumperHandoffInput): UploadMetadata {
	return {
		title: input.title,
		...(input.description ? { description: input.description } : {}),
		filename: input.file.name,
		mimeType: input.file.type || 'video/mp4',
		fileSize: input.file.size,
		...(input.durationSeconds ? { durationSeconds: input.durationSeconds } : {}),
		...(input.width ? { width: input.width } : {}),
		...(input.height ? { height: input.height } : {}),
		genre: 'bumper',
		keywords: ['showrunner-asset', 'ai-generated', 'bumper'],
		identityContext: {
			surfaceClass: 'team_asset',
			...(input.derivedFrom ? { derivedFrom: input.derivedFrom } : {})
		}
	} as UploadMetadata;
}

export function buildBumperPublishMetadata(input: BumperHandoffInput): PublishMetadata {
	return {
		title: input.title,
		...(input.description ? { description: input.description } : {}),
		genre: 'bumper',
		keywords: ['showrunner-asset', 'ai-generated', 'bumper'],
		surfaceClass: 'team_asset',
		...(input.derivedFrom ? { derivedFrom: input.derivedFrom } : {}),
		splitSheet: {
			allocations: [
				{
					creatorEmail: input.creatorEmail,
					creatorName: input.creatorName,
					percentage: 100,
					role: 'primary'
				}
			]
		}
	} as PublishMetadata;
}

export async function handoffBumperToRic(input: {
	pipeline: RicUploadPipelinePort;
	registration: BumperRegistrationPort;
	bumper: BumperHandoffInput;
	isCanonicalIdentityReuse?: (result: RicUploadCompletion) => boolean;
}): Promise<{
	contentDid: string;
	mediaDid?: string;
	projection: 'visible' | 'pending';
	projectionReceiptId?: string;
	publishTruth?: unknown;
	degraded: boolean;
	degradedReasons: readonly string[];
}> {
	const upload = await input.pipeline.start(
		input.bumper.file,
		buildBumperUploadMetadata(input.bumper)
	).complete;
	if (!upload.contentDid) {
		throw new RicBumperHandoffError(
			'ric_upload_missing_content_did',
			'RIC upload completed without a content DID'
		);
	}

	let published: RicPublishCompletion = { contentDid: upload.contentDid };
	if (!(input.isCanonicalIdentityReuse?.(upload) ?? false)) {
		published = await input.pipeline.publish(
			upload.contentDid,
			buildBumperPublishMetadata(input.bumper)
		);
	}
	if (!published.contentDid) {
		throw new RicBumperHandoffError(
			'ric_publish_missing_content_did',
			'RIC publish completed without a content DID'
		);
	}

	const projection = await input.registration.register({
		contentDid: published.contentDid,
		...(published.mediaDid ? { mediaDid: published.mediaDid } : {}),
		showrunnerDid: input.bumper.showrunnerDid,
		...(input.bumper.sourceSiteDid ? { sourceSiteDid: input.bumper.sourceSiteDid } : {}),
		surfaceClass: 'team_asset',
		genre: 'bumper'
	});
	if (projection.status !== 202 && (projection.status < 200 || projection.status >= 300)) {
		throw new RicBumperHandoffError(
			'ric_projection_refused',
			`Showrunner projection refused registration with status ${projection.status}`
		);
	}

	return {
		contentDid: published.contentDid,
		...(published.mediaDid ? { mediaDid: published.mediaDid } : {}),
		projection: projection.status === 202 ? 'pending' : 'visible',
		...(projection.receiptId ? { projectionReceiptId: projection.receiptId } : {}),
		...(published.publishTruth !== undefined ? { publishTruth: published.publishTruth } : {}),
		degraded: published.degraded === true,
		degradedReasons: published.degradedReasons ?? []
	};
}
