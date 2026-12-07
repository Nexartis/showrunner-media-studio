// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { configuredCloudDjMixBridge } from './dj-mix-cloud-bridge.ts';
import { createFalDjMixBridge } from './dj-mix-fal-bridge.ts';
import type { DjMixGenerationBridge } from './dj-mix-generation.ts';
import {
	DjMixImportError,
	type DjMixImportedAsset,
	type DjMixImportSource
} from './dj-mix-import.ts';
import { createProviderSettingsService, readProviderCredential } from './provider-settings.ts';
export interface ConfiguredDjMixProviderBridgeInput {
	runtime: Record<string, unknown>;
	artifactRoot: string;
	localTenantRef: string;
	settingsRoot: string;
	importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset>;
}
/** Explicit cloud configuration remains authoritative. Local fal is never a fallback after a cloud failure. */
export function configuredDjMixProviderBridge(
	input: ConfiguredDjMixProviderBridgeInput
): DjMixGenerationBridge | undefined {
	if (input.runtime.MEDIA_STUDIO_GENERATION_CLOUD_ORIGIN) return configuredCloudDjMixBridge(input);
	if (!input.localTenantRef.trim())
		throw new DjMixImportError(
			'generation_tenant_required',
			'A process-bound tenant is required.',
			503
		);
	const tenantDigest = createHash('sha256').update(input.localTenantRef).digest('hex');
	const settings = createProviderSettingsService({
		root: input.settingsRoot,
		environment: input.runtime
	});
	function current() {
		const selection = settings.selection('fal');
		return createFalDjMixBridge({
			journalRoot: join(input.artifactRoot, 'fal-jobs', tenantDigest),
			apiKey: () => readProviderCredential('fal', input.runtime),
			enabledEndpoints: selection.enabled ? [selection.defaultModelId] : [],
			importAsset: input.importAsset
		});
	}
	return {
		async capabilities() {
			if (!settings.selection('fal').enabled)
				return { available: false, reason: 'fal_provider_disabled', models: [] };
			return current().capabilities();
		},
		quote: (request) => current().quote(request),
		submit: (request) => current().submit(request),
		// Disabling new generation never strands reconciliation of an already submitted owned job.
		get: (request) => current().get(request)
	};
}
