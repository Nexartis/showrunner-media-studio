// SPDX-License-Identifier: MIT
import type { AgentEvent } from '$lib/platform/contracts/agent-events';

import type { ServerAuthorityDecisionResolver } from '$lib/auth/platform-guards';
import type {
	CloudGenerationRecoveryObserver,
	VerifiedProviderObservation
} from '$lib/server/generation/cloud-admission';

export interface FetchPort {
	fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface PlatformGatewayConfiguration {
	effectsMode: 'fixture' | 'live';
	authority?: { fetcher: FetchPort; path: string };
	approvals?: { fetcher: FetchPort; path: string };
	teamAssets?: { fetcher: FetchPort; path: string };
	recoveryObserver?: { fetcher: FetchPort; path: string };
	ownerPreferences?: { fetcher: FetchPort; path: string };
	agentEvents?: { fetcher: FetchPort; path: string };
}

export const PLATFORM_GATEWAY_PROTOCOL = {
	schema: 'media-studio-platform-gateway-bindings/v1',
	fixture: { requiredBindings: ['STUDIO_DB'], externalEffects: false },
	live: {
		requiredBindings: ['AUTHORITY_GATEWAY', 'APPROVALS_GATEWAY', 'RIC_GATEWAY'],
		requiredPaths: [
			'PLATFORM_AUTHORITY_PATH',
			'PLATFORM_APPROVALS_PATH',
			'PLATFORM_TEAM_ASSET_PATH'
		],
		externalEffects: true
	}
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function configuredPath(value: string | undefined): string | undefined {
	if (!value?.startsWith('/')) return undefined;
	return value;
}

function bearer(locals: App.Locals): string {
	if (!locals.accessToken) throw new Error('platform_gateway_access_token_unavailable');
	return locals.accessToken;
}

async function postJson(
	gateway: { fetcher: FetchPort; path: string },
	locals: App.Locals,
	body: unknown
): Promise<unknown> {
	const response = await gateway.fetcher.fetch(`https://platform.invalid${gateway.path}`, {
		method: 'POST',
		headers: {
			authorization: `Bearer ${bearer(locals)}`,
			'content-type': 'application/json',
			'x-media-studio-request-id': locals.requestId
		},
		body: JSON.stringify(body)
	});
	if (!response.ok) throw new Error(`platform_gateway_http_${response.status}`);
	return response.json();
}

export function platformGatewayConfiguration(env: App.Env): PlatformGatewayConfiguration {
	const gateway = (fetcher: FetchPort | undefined, path: string | undefined) =>
		fetcher && configuredPath(path) ? { fetcher, path: path as string } : undefined;
	return {
		effectsMode: env.PLATFORM_EFFECTS_MODE === 'fixture' ? 'fixture' : 'live',
		...(gateway(env.AUTHORITY_GATEWAY, env.PLATFORM_AUTHORITY_PATH)
			? { authority: gateway(env.AUTHORITY_GATEWAY, env.PLATFORM_AUTHORITY_PATH) }
			: {}),
		...(gateway(env.APPROVALS_GATEWAY, env.PLATFORM_APPROVALS_PATH)
			? { approvals: gateway(env.APPROVALS_GATEWAY, env.PLATFORM_APPROVALS_PATH) }
			: {}),
		...(gateway(env.RIC_GATEWAY, env.PLATFORM_TEAM_ASSET_PATH)
			? { teamAssets: gateway(env.RIC_GATEWAY, env.PLATFORM_TEAM_ASSET_PATH) }
			: {}),
		...(gateway(env.RECOVERY_OBSERVER_GATEWAY, env.PLATFORM_RECOVERY_PATH)
			? { recoveryObserver: gateway(env.RECOVERY_OBSERVER_GATEWAY, env.PLATFORM_RECOVERY_PATH) }
			: {}),
		...(gateway(env.OWNER_PREFERENCES_GATEWAY, env.PLATFORM_OWNER_PREFERENCES_PATH)
			? {
					ownerPreferences: gateway(
						env.OWNER_PREFERENCES_GATEWAY,
						env.PLATFORM_OWNER_PREFERENCES_PATH
					)
				}
			: {}),
		...(gateway(env.AGENT_EVENTS_GATEWAY, env.PLATFORM_AGENT_EVENTS_PATH)
			? { agentEvents: gateway(env.AGENT_EVENTS_GATEWAY, env.PLATFORM_AGENT_EVENTS_PATH) }
			: {})
	};
}

export function createCloudPlatformServices(
	configuration: PlatformGatewayConfiguration,
	locals: App.Locals
): NonNullable<App.Locals['platformServices']> {
	const fixtureAuthority: ServerAuthorityDecisionResolver | undefined =
		configuration.effectsMode === 'fixture'
			? {
					async resolveDecision(input) {
						return {
							schemaVersion: 'authority-decision/1',
							decisionId: `dev-fixture:${crypto.randomUUID()}`,
							grantId: 'media-studio-dev-fixture',
							active: true,
							outcome: 'allow',
							evaluatedAt: new Date().toISOString(),
							policy: { id: 'media-studio-dev-fixture', version: '1', digest: 'fixture-only' },
							reasonCodes: ['authenticated_dev_fixture'],
							obligations: input.riskClasses.map((riskClass) => ({
								type: 'nexartis.action',
								actions: [input.action],
								riskClass
							})),
							effectiveChain: ['media-studio-dev-fixture']
						};
					}
				}
			: undefined;
	const authority: ServerAuthorityDecisionResolver | undefined = configuration.authority
		? {
				async resolveDecision(input) {
					const value = await postJson(
						configuration.authority as NonNullable<typeof configuration.authority>,
						locals,
						{
							schema: 'media-studio-authority-resolution/v1',
							actor: {
								id: input.actor.id,
								roles: input.actor.roles,
								...(input.actor.tenantId ? { tenantId: input.actor.tenantId } : {})
							},
							action: input.action,
							riskClasses: input.riskClasses,
							resource: input.resource
						}
					);
					if (!isRecord(value) || !('decision' in value)) {
						throw new Error('platform_authority_response_invalid');
					}
					return value.decision;
				}
			}
		: fixtureAuthority;

	const recoveryObserver: CloudGenerationRecoveryObserver | undefined =
		configuration.recoveryObserver
			? {
					async observe(input) {
						const value = await postJson(
							configuration.recoveryObserver as NonNullable<typeof configuration.recoveryObserver>,
							locals,
							{
								schema: 'media-studio-provider-observation/v1',
								job: {
									id: input.job.id,
									tenantRef: input.job.tenantRef,
									providerJobId: input.job.providerJobId,
									status: input.job.status
								},
								candidate: input.candidate
							}
						);
						if (
							!isRecord(value) ||
							(value.outcome !== 'accepted' && value.outcome !== 'not_found') ||
							typeof value.evidenceDigest !== 'string' ||
							typeof value.observedAt !== 'string' ||
							(value.outcome === 'accepted' && typeof value.providerJobId !== 'string')
						) {
							throw new Error('platform_recovery_observation_invalid');
						}
						return value as unknown as VerifiedProviderObservation;
					}
				}
			: undefined;

	return {
		effectsMode: configuration.effectsMode,
		...(authority ? { authority } : {}),
		...(configuration.effectsMode === 'fixture'
			? {
					approvals: {
						async recordApproval(input) {
							return {
								approvalId: `dev-fixture:${input.commandId}`,
								receiptId: `dev-fixture-receipt:${input.commandId}`
							};
						}
					},
					teamAssetProjection: {
						async register(input) {
							return {
								status: 'visible' as const,
								contentDid: `did:webvh:local-did.ocmeregistry.com:content:${input.jobId}`,
								mediaDid: `did:webvh:local-did.ocmeregistry.com:media:${input.jobId}`,
								receiptId: `dev-fixture-ric:${input.commandId}`
							};
						}
					}
				}
			: {}),
		...(configuration.approvals
			? {
					approvals: {
						async recordApproval(input) {
							const value = await postJson(
								configuration.approvals as NonNullable<typeof configuration.approvals>,
								locals,
								{ schema: 'media-studio-approval-command/v1', ...input }
							);
							if (
								!isRecord(value) ||
								value.commandId !== input.commandId ||
								value.tenantRef !== input.tenantRef ||
								value.jobId !== input.jobId ||
								value.outputSha256 !== input.outputSha256 ||
								value.qualityReportSha256 !== input.qualityReportSha256 ||
								value.decision !== input.decision ||
								value.actorId !== input.actorId ||
								value.authorityDecisionId !== input.authorityDecisionId ||
								typeof value.approvalId !== 'string' ||
								typeof value.receiptId !== 'string'
							) {
								throw new Error('platform_approval_response_invalid');
							}
							return { approvalId: value.approvalId, receiptId: value.receiptId };
						}
					}
				}
			: {}),
		...(configuration.teamAssets
			? {
					teamAssetProjection: {
						async register(input) {
							const value = await postJson(
								configuration.teamAssets as NonNullable<typeof configuration.teamAssets>,
								locals,
								{ schema: 'media-studio-team-asset-command/v1', ...input }
							);
							if (
								!isRecord(value) ||
								value.commandId !== input.commandId ||
								value.tenantRef !== input.tenantRef ||
								value.jobId !== input.jobId ||
								value.outputSha256 !== input.outputSha256 ||
								value.approvalId !== input.approvalId ||
								value.actorId !== input.actorId ||
								value.authorityDecisionId !== input.authorityDecisionId ||
								value.surfaceClass !== input.surfaceClass ||
								value.genre !== input.genre ||
								(value.status !== 'visible' && value.status !== 'pending') ||
								typeof value.contentDid !== 'string' ||
								(value.mediaDid !== undefined && typeof value.mediaDid !== 'string') ||
								(value.receiptId !== undefined && typeof value.receiptId !== 'string')
							) {
								throw new Error('platform_team_asset_response_invalid');
							}
							return {
								status: value.status,
								contentDid: value.contentDid,
								...(typeof value.mediaDid === 'string' ? { mediaDid: value.mediaDid } : {}),
								...(typeof value.receiptId === 'string' ? { receiptId: value.receiptId } : {})
							};
						}
					}
				}
			: {}),
		...(recoveryObserver ? { generationRecoveryObserver: recoveryObserver } : {}),
		...(configuration.ownerPreferences
			? {
					ownerPreferences: {
						loadSignedResponse: () =>
							postJson(
								configuration.ownerPreferences as NonNullable<
									typeof configuration.ownerPreferences
								>,
								locals,
								{ schema: 'media-studio-owner-preferences-query/v1' }
							)
					}
				}
			: {}),
		...(configuration.agentEvents
			? {
					agentEvents: {
						async publish(event: AgentEvent) {
							await postJson(
								configuration.agentEvents as NonNullable<typeof configuration.agentEvents>,
								locals,
								event
							);
						}
					}
				}
			: {})
	};
}
