// SPDX-License-Identifier: MIT
import type { ServerAuthorityDecisionResolver } from '$lib/auth/platform-guards';
import type {
	CloudGenerationAdmissionService,
	CloudGenerationLifecycleService,
	CloudGenerationRecoveryObserver
} from '$lib/server/generation/cloud-admission';
import type { ControlPlaneStore } from '$lib/server/local-sqlite';
import type { CloudReviewControlPlane } from '$lib/server/generation/cloud-review';
import type { AgentEvent } from '$lib/platform/contracts/agent-events';
import type { StudioProjectAccessResolver } from '$lib/server/studio-project-access';
import type { ShowrunnerIdentityState } from '$lib/showrunner/contracts';
import type { ShowrunnerIdentityBindingResolver } from '$lib/server/showrunner-identity';

declare global {
	namespace App {
		interface Error {
			code?: string;
			requestId?: string;
		}
		interface Locals {
			requestId: string;
			user: {
				isAuthenticated: boolean;
				id: string;
				email: string;
				roles: string[];
				platformAdmin?: boolean;
			} | null;
			accessToken: string | null;
			/**
			 * Resolved deployment label (`local` | `feature` | `dev` | `prod`).
			 * Optional in the type so unit fixtures that build a partial locals
			 * object stay honest; the server handle always sets it.
			 */
			deploymentEnv?: 'local' | 'feature' | 'dev' | 'prod';
			/** Resolved remote plane (`local` | `dev` | `prod`). */
			studioEnv?: 'local' | 'dev' | 'prod';
			/** How the request authenticated, when it did. */
			authSource?: 'bearer' | 'session-cookie' | 'test';
			tenantRef?: string;
			platformServices?: {
				showrunnerIdentityBinding?: ShowrunnerIdentityBindingResolver;
				studioProjectAccess?: StudioProjectAccessResolver;
				effectsMode?: 'fixture' | 'live';
				authority?: ServerAuthorityDecisionResolver;
				generationAdmission?: CloudGenerationAdmissionService;
				generationLifecycle?: CloudGenerationLifecycleService;
				generationRecoveryObserver?: CloudGenerationRecoveryObserver;
				localControlPlane?: ControlPlaneStore;
				cloudReviewControlPlane?: CloudReviewControlPlane;
				ownerPreferences?: { loadSignedResponse(): Promise<unknown> };
				agentEvents?: { publish(event: AgentEvent): Promise<void> };
				approvals?: {
					recordApproval(input: {
						commandId: string;
						tenantRef: string;
						jobId: string;
						outputSha256: string;
						qualityReportSha256: string;
						decision: 'approve' | 'reject';
						actorId: string;
						authorityDecisionId: string;
					}): Promise<{ approvalId: string; receiptId: string }>;
				};
				teamAssetProjection?: {
					register(input: {
						commandId: string;
						tenantRef: string;
						jobId: string;
						outputSha256: string;
						approvalId: string;
						actorId: string;
						authorityDecisionId: string;
						surfaceClass: 'team_asset';
						genre: 'bumper';
					}): Promise<{
						status: 'visible' | 'pending';
						contentDid: string;
						mediaDid?: string;
						receiptId?: string;
					}>;
				};
			};
		}
		interface PageData {
			showrunnerIdentity: ShowrunnerIdentityState;
		}
		interface Platform {
			env: Env;
			ctx?: ExecutionContext;
			caches?: CacheStorage;
		}
		interface Env {
			ASSETS?: Fetcher;
			STUDIO_DB?: D1Database;
			STUDIO_MEDIA?: R2Bucket;
			IMAGES?: ImagesBinding;
			GENERATION_QUEUE?: Queue;
			GENERATION_WORKFLOW?: Workflow;
			RIC_GATEWAY?: Fetcher;
			AUTHORITY_GATEWAY?: Fetcher;
			APPROVALS_GATEWAY?: Fetcher;
			RECOVERY_OBSERVER_GATEWAY?: Fetcher;
			OWNER_PREFERENCES_GATEWAY?: Fetcher;
			AGENT_EVENTS_GATEWAY?: Fetcher;
			CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
			ENVIRONMENT?: string;
			MEDIA_STUDIO_RUNTIME?: string;
			MEDIA_STUDIO_TENANT_REF?: string;
			SITE_NAME?: string;
			VITE_BASE_URL?: string;
			BASE_URL?: string;
			SENTINEL_API_URL?: string;
			SENTINEL_JWKS_URL?: string;
			VITE_SENTINEL_API_URL?: string;
			RIC_GATEWAY_URL?: string;
			SHOWRUNNER_BASE_URL?: string;
			KRAKEN_URL?: string;
			KRAKEN_API_URL?: string;
			KRAKEN_APP_ID?: string;
			MAX_DAILY_SPEND_USD?: string;
			SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS?: string;
			SEEDANCE_PRICING_VERSION?: string;
			ASSET_BROKER_BASE_URL?: string;
			ASSET_BROKER_SECRET?: string;
			MEDIA_ASSET_CAPABILITY_TTL_SECONDS?: string;
			PLATFORM_AUTHORITY_PATH?: string;
			PLATFORM_APPROVALS_PATH?: string;
			PLATFORM_TEAM_ASSET_PATH?: string;
			PLATFORM_RECOVERY_PATH?: string;
			PLATFORM_OWNER_PREFERENCES_PATH?: string;
			PLATFORM_AGENT_EVENTS_PATH?: string;
			PLATFORM_EFFECTS_MODE?: string;
			HLS_CANARY_ENABLED?: string;
			ENCODER_GITHUB_TOKEN?: string;
			ENCODER_CALLBACK_SECRET?: string;
			ENCODER_REPO_OWNER?: string;
			ENCODER_REPO_NAME?: string;
			HLS_SOURCE_BUCKET?: string;
			HLS_DEST_BUCKET?: string;
			HLS_CALLBACK_URL?: string;
			MEDIA_STUDIO_SIDECAR_NONCE?: string;
		}
	}
}

export {};
