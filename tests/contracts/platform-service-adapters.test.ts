// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { authorizeResolvedPlatformAction } from '../../src/lib/auth/platform-guards';
import {
	createCloudPlatformServices,
	type FetchPort
} from '../../src/lib/server/platform-service-adapters';

function fetcher(handler: (request: Request) => unknown | Promise<unknown>): FetchPort {
	return {
		async fetch(input, init) {
			const request = new Request(input, init);
			return Response.json(await handler(request));
		}
	};
}

function locals(): App.Locals {
	return {
		requestId: 'request-platform-chain',
		accessToken: 'test-key',
		tenantRef: 'musicvideoshow',
		user: {
			isAuthenticated: true,
			id: 'showrunner-1',
			email: 'showrunner@example.invalid',
			roles: ['showrunner']
		}
	};
}

describe('cloud platform service adapters', () => {
	it('binds authenticated authority, receipt approval, and team-asset commands', async () => {
		const calls: Array<{ path: string; authorization: string | null; body: unknown }> = [];
		const gateway = fetcher(async (request) => {
			const body = await request.json();
			calls.push({
				path: new URL(request.url).pathname,
				authorization: request.headers.get('authorization'),
				body
			});
			if (new URL(request.url).pathname === '/authority') {
				return {
					decision: {
						schemaVersion: 'authority-decision/1',
						decisionId: 'decision-platform',
						grantId: 'grant-platform',
						active: true,
						outcome: 'allow',
						evaluatedAt: new Date().toISOString(),
						policy: { id: 'platform', version: '1', digest: 'digest' },
						reasonCodes: ['server_resolved'],
						obligations: [
							{
								type: 'nexartis.action',
								actions: ['media-studio.decide-bumper'],
								riskClass: 'additive'
							}
						],
						effectiveChain: ['grant-platform']
					}
				};
			}
			if (new URL(request.url).pathname === '/approvals') {
				return {
					commandId: body.commandId,
					tenantRef: body.tenantRef,
					jobId: body.jobId,
					outputSha256: body.outputSha256,
					qualityReportSha256: body.qualityReportSha256,
					decision: body.decision,
					actorId: body.actorId,
					authorityDecisionId: body.authorityDecisionId,
					approvalId: 'approval-platform',
					receiptId: 'receipt-platform'
				};
			}
			return {
				commandId: body.commandId,
				tenantRef: body.tenantRef,
				jobId: body.jobId,
				outputSha256: body.outputSha256,
				approvalId: body.approvalId,
				actorId: body.actorId,
				authorityDecisionId: body.authorityDecisionId,
				surfaceClass: body.surfaceClass,
				genre: body.genre,
				status: 'pending',
				contentDid: 'did:content:server-managed',
				mediaDid: 'did:media:server-managed',
				receiptId: 'receipt-ric'
			};
		});
		const appLocals = locals();
		const services = createCloudPlatformServices(
			{
				effectsMode: 'live',
				authority: { fetcher: gateway, path: '/authority' },
				approvals: { fetcher: gateway, path: '/approvals' },
				teamAssets: { fetcher: gateway, path: '/team-assets' }
			},
			appLocals
		);
		const authorized = await authorizeResolvedPlatformAction({
			actor: appLocals.user,
			resolver: services.authority,
			action: 'media-studio.decide-bumper',
			riskClasses: ['additive'],
			resource: { kind: 'media-output-sha256', digest: 'a'.repeat(64) }
		});
		const approval = await services.approvals?.recordApproval({
			commandId: 'approval-command-1',
			tenantRef: 'musicvideoshow',
			jobId: 'job-1',
			outputSha256: 'a'.repeat(64),
			qualityReportSha256: 'b'.repeat(64),
			decision: 'approve',
			actorId: authorized.actor.id,
			authorityDecisionId: authorized.decision.decisionId
		});
		const projection = await services.teamAssetProjection?.register({
			commandId: 'registration-command-1',
			tenantRef: 'musicvideoshow',
			jobId: 'job-1',
			outputSha256: 'a'.repeat(64),
			approvalId: 'approval-command-1',
			actorId: authorized.actor.id,
			authorityDecisionId: authorized.decision.decisionId,
			surfaceClass: 'team_asset',
			genre: 'bumper'
		});

		expect(approval).toEqual({ approvalId: 'approval-platform', receiptId: 'receipt-platform' });
		expect(projection).toEqual({
			status: 'pending',
			contentDid: 'did:content:server-managed',
			mediaDid: 'did:media:server-managed',
			receiptId: 'receipt-ric'
		});
		expect(calls.map((call) => call.path)).toEqual(['/authority', '/approvals', '/team-assets']);
		expect(calls.every((call) => call.authorization === 'Bearer test-key')).toBe(true);
	});

	it('rejects platform effects that do not echo the exact authoritative command', async () => {
		const mismatched = fetcher(async (request) => {
			const body = (await request.json()) as Record<string, unknown>;
			return {
				...body,
				jobId: 'different-job',
				approvalId: 'approval-platform',
				receiptId: 'receipt-platform'
			};
		});
		const services = createCloudPlatformServices(
			{
				effectsMode: 'live',
				approvals: { fetcher: mismatched, path: '/approvals' }
			},
			locals()
		);

		await expect(
			services.approvals?.recordApproval({
				commandId: 'approval-command-1',
				tenantRef: 'musicvideoshow',
				jobId: 'job-1',
				outputSha256: 'a'.repeat(64),
				qualityReportSha256: 'b'.repeat(64),
				decision: 'approve',
				actorId: 'showrunner-1',
				authorityDecisionId: 'decision-platform'
			})
		).rejects.toThrow('platform_approval_response_invalid');
	});

	it('rejects approval and registration echoes with identity or evidence drift', async () => {
		const approvalMismatch = fetcher(async (request) => {
			const body = (await request.json()) as Record<string, unknown>;
			return {
				...body,
				actorId: 'different-actor',
				approvalId: 'approval-platform',
				receiptId: 'receipt-platform'
			};
		});
		const registrationMismatch = fetcher(async (request) => {
			const body = (await request.json()) as Record<string, unknown>;
			return {
				...body,
				approvalId: 'different-approval',
				status: 'visible',
				contentDid: 'did:content:server-managed'
			};
		});
		const classificationMismatch = fetcher(async (request) => {
			const body = (await request.json()) as Record<string, unknown>;
			return {
				...body,
				genre: 'micro_drama',
				status: 'visible',
				contentDid: 'did:content:wrong-classification'
			};
		});
		const approvalServices = createCloudPlatformServices(
			{
				effectsMode: 'live',
				approvals: { fetcher: approvalMismatch, path: '/approvals' }
			},
			locals()
		);
		const registrationServices = createCloudPlatformServices(
			{
				effectsMode: 'live',
				teamAssets: { fetcher: registrationMismatch, path: '/team-assets' }
			},
			locals()
		);
		const classificationServices = createCloudPlatformServices(
			{
				effectsMode: 'live',
				teamAssets: { fetcher: classificationMismatch, path: '/team-assets' }
			},
			locals()
		);

		await expect(
			approvalServices.approvals?.recordApproval({
				commandId: 'approval-command-1',
				tenantRef: 'musicvideoshow',
				jobId: 'job-1',
				outputSha256: 'a'.repeat(64),
				qualityReportSha256: 'b'.repeat(64),
				decision: 'approve',
				actorId: 'showrunner-1',
				authorityDecisionId: 'decision-platform'
			})
		).rejects.toThrow('platform_approval_response_invalid');
		await expect(
			registrationServices.teamAssetProjection?.register({
				commandId: 'registration-command-1',
				tenantRef: 'musicvideoshow',
				jobId: 'job-1',
				outputSha256: 'a'.repeat(64),
				approvalId: 'approval-command-1',
				actorId: 'showrunner-1',
				authorityDecisionId: 'decision-platform',
				surfaceClass: 'team_asset',
				genre: 'bumper'
			})
		).rejects.toThrow('platform_team_asset_response_invalid');
		await expect(
			classificationServices.teamAssetProjection?.register({
				commandId: 'registration-command-1',
				tenantRef: 'musicvideoshow',
				jobId: 'job-1',
				outputSha256: 'a'.repeat(64),
				approvalId: 'approval-command-1',
				actorId: 'showrunner-1',
				authorityDecisionId: 'decision-platform',
				surfaceClass: 'team_asset',
				genre: 'bumper'
			})
		).rejects.toThrow('platform_team_asset_response_invalid');
	});

	it('fails closed by omitting adapters when a binding or protocol path is not configured', () => {
		expect(createCloudPlatformServices({ effectsMode: 'live' }, locals())).toEqual({
			effectsMode: 'live'
		});
	});
});
