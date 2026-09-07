import { json, type RequestHandler } from '@sveltejs/kit';

import {
	authorizeResolvedPlatformAction,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import { CloudReviewError } from '$lib/server/generation/cloud-review';
import {
	AbiOptionChoiceError,
	parseAbiOptionChoiceResponse,
	type AbiOptionChoiceRequest
} from '$lib/platform/abi-option-choice';
import { ControlPlaneConflictError } from '$lib/server/local-sqlite/errors';
import { isResponse, requireLocalControlPlane } from '../local/_control-plane';
import {
	resolveStudioProjectAccess,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

function approvalRequest(outputSha256: string): AbiOptionChoiceRequest {
	return {
		id: `approval:${outputSha256}`,
		kind: 'option',
		question: 'Approve this exact bumper delivery-master digest?',
		options: [
			{ id: 'approve', label: 'Approve bumper' },
			{ id: 'reject', label: 'Reject bumper' }
		],
		suggestedDefaultFirst: false
	};
}

export const POST: RequestHandler = async (event) => {
	try {
		const body = (await event.request.json()) as Record<string, unknown>;
		if (event.platform?.env.MEDIA_STUDIO_RUNTIME !== 'cloudflare') {
			const context = requireLocalControlPlane(event);
			if (isResponse(context)) return context;
			const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
			const evidence = jobId ? context.store.getFixtureReviewEvidence(jobId) : undefined;
			if (
				!evidence ||
				evidence.quality.status !== 'passed' ||
				(evidence.job.status !== 'ready_for_review' && !evidence.approval)
			) {
				return json({ ok: false, error_class: 'approval_evidence_unavailable' }, { status: 409 });
			}
			if (
				typeof body.outputSha256 === 'string' &&
				body.outputSha256 !== evidence.deliveryArtifact.sha256
			) {
				return json({ ok: false, error_class: 'approval_output_digest_mismatch' }, { status: 409 });
			}
			const outputSha256 = evidence.deliveryArtifact.sha256;
			const choice = parseAbiOptionChoiceResponse(approvalRequest(outputSha256), body.choice);
			const { actor, decision } = await authorizeResolvedPlatformAction({
				actor: event.locals.user,
				resolver: event.locals.platformServices?.authority,
				action: 'media-studio.decide-bumper',
				riskClasses: ['additive'],
				resource: { kind: 'media-output-sha256', digest: outputSha256 }
			});
			const recorded = context.store.recordFixtureApproval({
				jobId,
				decision: choice.selection[0] as 'approve' | 'reject',
				actorId: actor.id,
				authorityDecisionId: decision.decisionId
			});
			return json({ ok: true, ...recorded }, { status: 201 });
		}
		if (body.outputSha256 !== undefined) {
			return json(
				{ ok: false, error_class: 'approval_server_managed_evidence_required' },
				{ status: 400 }
			);
		}
		const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
		const tenantRef = event.locals.tenantRef;
		const store = event.locals.platformServices?.cloudReviewControlPlane;
		if (!jobId || !tenantRef || !store) {
			return json({ ok: false, error_class: 'cloud_review_unavailable' }, { status: 503 });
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
			return json({ ok: false, error_class: 'studio_project_edit_forbidden' }, { status: 403 });
		}
		const outputSha256 = evidence.outputSha256;
		const choice = parseAbiOptionChoiceResponse(approvalRequest(outputSha256), body.choice);
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: event.locals.user,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.decide-bumper',
			riskClasses: ['additive'],
			resource: { kind: 'media-output-sha256', digest: outputSha256 }
		});
		const recorder = event.locals.platformServices?.approvals;
		if (!recorder) {
			return json({ ok: false, error_class: 'approval_recorder_unavailable' }, { status: 503 });
		}
		const claimed = await store.claimApproval({
			jobId,
			tenantRef,
			decision: choice.selection[0] as 'approve' | 'reject',
			actorId: actor.id,
			authorityDecisionId: decision.decisionId
		});
		if (claimed.status === 'confirmed') {
			return json({ ok: true, duplicate: true, ...claimed }, { status: 200 });
		}
		const recorded = await recorder.recordApproval({
			commandId: claimed.commandId,
			tenantRef: claimed.tenantRef,
			jobId: claimed.jobId,
			outputSha256: claimed.outputSha256,
			qualityReportSha256: claimed.qualityReportSha256,
			decision: claimed.decision,
			actorId: claimed.actorId,
			authorityDecisionId: claimed.authorityDecisionId
		});
		const confirmed = await store.confirmApproval({
			commandId: claimed.commandId,
			tenantRef,
			platformApprovalId: recorded.approvalId,
			platformReceiptId: recorded.receiptId
		});
		return json({ ok: true, duplicate: false, ...confirmed }, { status: 201 });
	} catch (error) {
		if (error instanceof StudioProjectAccessError) {
			return json(
				{ ok: false, error_class: error.errorClass, message: error.message },
				{ status: error.status }
			);
		}
		if (error instanceof CloudReviewError) {
			return json(
				{ ok: false, error_class: error.code, message: error.message },
				{ status: error.status }
			);
		}
		if (error instanceof ControlPlaneConflictError) {
			return json(
				{ ok: false, error_class: 'approval_evidence_conflict', message: error.message },
				{ status: 409 }
			);
		}
		if (error instanceof AbiOptionChoiceError || error instanceof SyntaxError) {
			return json(
				{
					ok: false,
					error_class:
						error instanceof AbiOptionChoiceError ? error.code : 'approval_request_invalid',
					message: error.message
				},
				{ status: 400 }
			);
		}
		return platformGuardResponse(error);
	}
};
