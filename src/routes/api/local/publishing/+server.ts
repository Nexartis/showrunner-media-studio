// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { requireLocalControlPlane, localApiError } from '../_control-plane';
import {
	readBoundedJson,
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError
} from '$lib/server/local-request-guard';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import {
	createPublishingReleaseService,
	PublishingReleaseError
} from '$lib/server/publishing-release';
import {
	createPublishingArtworkProvider,
	PublishingArtworkProviderError
} from '$lib/server/publishing-artwork';
import { publishingHandoffRequest, publishingLaunchRecordRequest } from '$lib/publishing/delivery';
const artworkInput = {
	projectId: z.string(),
	expectedRevision: z.number().int().min(1),
	slot: z.number().int().min(0).max(100)
};
const takeId = z.string().uuid();
const requestSchema = z.discriminatedUnion('action', [
	publishingLaunchRecordRequest.extend({ action: z.literal('record-launch-evidence') }),
	z
		.object({
			action: z.literal('artwork-quote'),
			...artworkInput,
			prompt: z.string().trim().min(10).max(2500)
		})
		.strict(),
	z
		.object({
			action: z.literal('artwork-generate'),
			...artworkInput,
			takeId,
			credits: z.number().int().nonnegative()
		})
		.strict(),
	z.object({ action: z.literal('artwork-poll'), ...artworkInput, takeId }).strict(),
	z
		.object({ action: z.literal('artwork-approve'), ...artworkInput, takeId: takeId.optional() })
		.strict(),
	z
		.object({
			action: z.literal('import'),
			packagePath: z.string().min(1).max(4096),
			expectedRevision: z.number().int().min(0)
		})
		.strict(),
	z
		.object({
			action: z.literal('review'),
			projectId: z.string(),
			release: z.unknown(),
			expectedRevision: z.number().int().min(0)
		})
		.strict()
]);
function failure(error: unknown) {
	if (error instanceof PublishingArtworkProviderError)
		return localApiError('publishing_artwork_provider', 502, error.message);
	if (error instanceof PublishingReleaseError)
		return localApiError(error.code, error.status, error.message);
	if (error instanceof RequestBodyError)
		return localApiError(error.errorClass, error.status, error.message);
	if (error instanceof SyntaxError || error instanceof z.ZodError)
		return localApiError('publishing_request_invalid', 400, 'Check the publishing request fields.');
	return localApiError(
		'publishing_operation_failed',
		503,
		'Release operation failed. Check local media availability and try again.'
	);
}
export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	const origin = event.request.headers.get('origin');
	if (
		event.request.headers.get('sec-fetch-site') === 'cross-site' ||
		(origin && origin !== event.url.origin)
	)
		return localApiError(
			'publishing_same_origin_required',
			403,
			'Use the local Publishing workspace.'
		);
	try {
		const runtime: Record<string, unknown> = { ...env, ...event.platform?.env };
		const service = createPublishingReleaseService(
			context.store,
			context.tenantRef,
			resolveMediaRoots(runtime).roots,
			createPublishingArtworkProvider(runtime.MEDIA_STUDIO_AETHR_CLIENT_PATH)
		);
		const projectId = event.url.searchParams.get('projectId');
		if (event.url.searchParams.get('export') === 'handoff') {
			const input = publishingHandoffRequest.parse({
				projectId,
				expectedRevision: Number(event.url.searchParams.get('revision')),
				destination: event.url.searchParams.get('destination')
			});
			return json(await service.prepareHandoff(input), {
				headers: {
					'cache-control': 'no-store',
					'content-disposition': `attachment; filename="${input.destination}-handoff.json"`
				}
			});
		}
		if (event.url.searchParams.get('export') === 'metadata') {
			if (!projectId)
				return localApiError('publishing_project_invalid', 400, 'Choose a saved release.');
			return json(await service.exportMetadata(projectId), {
				headers: {
					'cache-control': 'no-store',
					'content-disposition': 'attachment; filename="release-metadata.json"'
				}
			});
		}
		return json(
			{ ok: true, ...(projectId ? service.get(projectId) : { releases: service.list() }) },
			{ headers: { 'cache-control': 'no-store' } }
		);
	} catch (error) {
		return failure(error);
	}
};
export const PUT: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	const origin = event.request.headers.get('origin');
	if (
		event.request.headers.get('sec-fetch-site') === 'cross-site' ||
		(origin && origin !== event.url.origin)
	)
		return localApiError(
			'publishing_same_origin_required',
			403,
			'Use the local Publishing workspace.'
		);
	try {
		const body = requestSchema.parse(await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES));
		const runtime: Record<string, unknown> = { ...env, ...event.platform?.env };
		const service = createPublishingReleaseService(
			context.store,
			context.tenantRef,
			resolveMediaRoots(runtime).roots,
			createPublishingArtworkProvider(runtime.MEDIA_STUDIO_AETHR_CLIENT_PATH)
		);
		if (body.action === 'record-launch-evidence') {
			return json(
				{
					ok: true,
					...service.recordLaunchEvidence({
						projectId: body.projectId,
						expectedRevision: body.expectedRevision,
						evidence: body.evidence
					})
				},
				{ headers: { 'cache-control': 'no-store' } }
			);
		}
		const result = await (body.action === 'import'
			? service.importPackage(body)
			: body.action === 'review'
				? service.save(body)
				: body.action === 'artwork-quote'
					? service.quoteArtwork(body)
					: body.action === 'artwork-generate'
						? service.startArtwork(body)
						: body.action === 'artwork-poll'
							? service.pollArtwork(body)
							: service.approveArtwork(body));
		return json({ ok: true, ...result }, { headers: { 'cache-control': 'no-store' } });
	} catch (error) {
		return failure(error);
	}
};
