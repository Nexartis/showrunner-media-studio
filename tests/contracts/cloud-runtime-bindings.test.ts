// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface WranglerEnvironment {
	vars?: Record<string, string>;
	services?: Array<{ binding: string; service: string }>;
	workers_dev?: boolean;
	preview_urls?: boolean;
	containers?: Array<{ class_name: string; image: string; max_instances: number }>;
	durable_objects?: { bindings?: Array<{ name: string; class_name: string }> };
	r2_buckets?: Array<{ binding: string; bucket_name: string }>;
}

interface WranglerConfig {
	env?: Record<string, WranglerEnvironment>;
}

function config(path: string): WranglerConfig {
	return JSON.parse(
		readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
	) as WranglerConfig;
}

describe('cloud runtime trust-boundary bindings', () => {
	it('binds live authority, approval, and registration services with explicit paths', () => {
		const dev = config('wrangler.jsonc').env?.dev;
		expect(dev?.vars).toMatchObject({
			PLATFORM_EFFECTS_MODE: 'live',
			PLATFORM_AUTHORITY_PATH: '/authority',
			PLATFORM_APPROVALS_PATH: '/approvals',
			PLATFORM_TEAM_ASSET_PATH: '/team-assets'
		});
		expect(
			Object.fromEntries((dev?.services ?? []).map((entry) => [entry.binding, entry.service]))
		).toMatchObject({
			AUTHORITY_GATEWAY: 'the-registry-interface-cube-gateway-dev',
			APPROVALS_GATEWAY: 'the-registry-interface-cube-gateway-dev',
			RIC_GATEWAY: 'the-registry-interface-cube-gateway-dev'
		});
	});

	it('binds the live generation worker to explicit technical media QC', () => {
		const dev = config('wrangler.generation.jsonc').env?.dev;
		expect(
			Object.fromEntries((dev?.services ?? []).map((entry) => [entry.binding, entry.service]))
		).toMatchObject({
			MEDIA_QUALITY_GATE: 'musicvideoshow-media-studio-quality-dev'
		});
		const quality = config('wrangler.quality.jsonc').env?.dev;
		expect(quality).toMatchObject({ workers_dev: false, preview_urls: false });
		expect(quality?.containers).toEqual([
			{
				class_name: 'QualityInspectorContainer',
				image: './workers/quality/Dockerfile',
				max_instances: 4
			}
		]);
		expect(quality?.durable_objects?.bindings).toEqual([
			{ name: 'QUALITY_INSPECTOR', class_name: 'QualityInspectorContainer' }
		]);
		expect(quality?.r2_buckets).toEqual([
			{ binding: 'STUDIO_MEDIA', bucket_name: 'musicvideoshow-media-studio-dev-media' }
		]);
	});
});
