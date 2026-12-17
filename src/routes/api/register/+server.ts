// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import {
	authorizeResolvedPlatformAction,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import { CloudReviewError } from '$lib/server/generation/cloud-review';
import { ControlPlaneConflictError } from '$lib/server/local-sqlite/errors';
import { refusalBody } from '$lib/server/api-response';
import { isResponse, requireLocalControlPlane } from '../local/_control-plane';
import {
	resolveStudioProjectAccess,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

function refusal(errorClass: string, message: string, status: number): Response {
	return json(refusalBody(errorClass, message), { status });
}

export const POST: RequestHandler = async (event) => {
	try {
		const body = (await event.request.json()) as Record<string, unknown>;
		if (event.platform?.env.MEDIA_STUDIO_RUNTIME !== 'cloudflare') {
			if (body.contentDid !== undefined || body.mediaDid !== undefined) {
				return refusal(
					'registration_server_managed_identifiers_required',
					'Content and media identifiers are server-managed.',
					400
				);
			}
			const context = requireLocalControlPlane(event);
			if (isResponse(context)) return context;
			const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
			const evidence = jobId ? context.store.getFixtureReviewEvidence(jobId) : undefined;
			if (
				!evidence ||
				evidence.job.status !== 'approved' ||
				evidence.quality.status !== 'passed' ||
				evidence.approval?.decision !== 'approve'
			) {
				return refusal(
					'registration_approval_evidence_unavailable',
					'Exact approved and quality-passed evidence is required before registration.',
					409
				);
			}
			if (
				typeof body.outputSha256 === 'string' &&
				body.outputSha256 !== evidence.deliveryArtifact.sha256
			) {
				return refusal(
					'registration_output_digest_mismatch',
					'The supplied output digest does not match the approved delivery artifact.',
					409
				);
			}
			const { actor, decision } = await authorizeResolvedPlatformAction({
				actor: event.locals.user,
				resolver: event.locals.platformServices?.authority,
				action: 'media-studio.register-bumper',
				riskClasses: ['additive', 'egress'],
				resource: {
					kind: 'media-output-sha256',
					digest: evidence.deliveryArtifact.sha256
				}
			});
			const result = context.store.recordFixtureHandoff({
				jobId,
				actorId: actor.id,
				authorityDecisionId: decision.decisionId
			});
			return json(
				{
					ok: true,
					projection: 'visible',
					...result
				},
				{ status: 200 }
			);
		}
		if (
			body.contentDid !== undefined ||
			body.mediaDid !== undefined ||
			body.outputSha256 !== undefined
		) {
			return refusal(
				'registration_server_managed_evidence_required',
				'Registration evidence is server-managed.',
				400
			);
		}
		const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
		const tenantRef = event.locals.tenantRef;
		const store = event.locals.platformServices?.cloudReviewControlPlane;
		if (!jobId || !tenantRef || !store) {
			return refusal(
				'cloud_registration_unavailable',
				'Cloud registration evidence is not available for this request.',
				503
			);
		}
		const evidence = await store.resolveReviewEvidence(jobId, tenantRef);
		const projectActor = requireSentinelActor(event.locals.user);
		const projectAccess = await resolveStudioProjectAccess({
			resolver: event.locals.platformServices?.studioProjectAccess,
			db: event.platform?.env.STUDIO_DB,
			tenantRef,
			projectId: evidence.projectId,
			actorId: projectActor.id
		});
		if (!projectAccess.canEdit) {
			return refusal(
				'studio_project_edit_forbidden',
				'This actor cannot register output for the project.',
				403
			);
		}
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: event.locals.user,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.register-bumper',
			riskClasses: ['additive', 'egress'],
			resource: { kind: 'media-output-sha256', digest: evidence.outputSha256 }
		});
		const registrar = event.locals.platformServices?.teamAssetProjection;
		if (!registrar) {
			return refusal(
				'team_asset_projection_unavailable',
				'Team asset projection is not configured for this environment.',
				503
			);
		}
		const claimed = await store.claimRegistration({
			jobId,
			tenantRef,
			actorId: actor.id,
			authorityDecisionId: decision.decisionId
		});
		if (claimed.status === 'confirmed') {
			return json(
				{ ok: true, duplicate: true, projection: claimed.projectionStatus, ...claimed },
				{ status: 200 }
			);
		}
		const result = await registrar.register({
			commandId: claimed.commandId,
			tenantRef: claimed.tenantRef,
			jobId: claimed.jobId,
			outputSha256: claimed.outputSha256,
			approvalId: claimed.approvalId,
			actorId: claimed.actorId,
			authorityDecisionId: claimed.authorityDecisionId,
			surfaceClass: 'team_asset',
			genre: 'bumper'
		});
		const confirmed = await store.confirmRegistration({
			commandId: claimed.commandId,
			tenantRef,
			contentDid: result.contentDid,
			...(result.mediaDid ? { mediaDid: result.mediaDid } : {}),
			projectionStatus: result.status,
			...(result.receiptId ? { platformReceiptId: result.receiptId } : {})
		});
		return json(
			{
				ok: true,
				duplicate: false,
				projection: confirmed.projectionStatus,
				...confirmed
			},
			{ status: result.status === 'pending' ? 202 : 200 }
		);
	} catch (error) {
		if (error instanceof StudioProjectAccessError) {
			return refusal(error.errorClass, error.message, error.status);
		}
		if (error instanceof CloudReviewError) {
			return refusal(error.code, error.message, error.status);
		}
		if (error instanceof ControlPlaneConflictError) {
			return refusal('registration_evidence_conflict', error.message, 409);
		}
		if (error instanceof SyntaxError) {
			return refusal(
				'registration_request_invalid',
				'Registration request JSON is malformed.',
				400
			);
		}
		return platformGuardResponse(error);
	}
};
