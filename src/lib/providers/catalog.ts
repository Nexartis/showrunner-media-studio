// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
export type ProviderCategory = 'video' | 'ai' | 'research';
export type ProviderId =
	| 'fal'
	| 'runway'
	| 'kling'
	| 'replicate'
	| 'comfy'
	| 'openrouter'
	| 'anthropic'
	| 'openai'
	| 'exa'
	| 'jina'
	| 'voyage';
export interface ProviderModel {
	id: string;
	label: string;
	kind: 'video' | 'ai' | 'research';
	durations: number[];
	resolutions: string[];
	generationSupported: boolean;
	docsUrl: string;
}
export interface ProviderView {
	id: ProviderId;
	label: string;
	category: ProviderCategory;
	configured: boolean;
	credentialHint?: string;
	source: 'env' | 'credential-store' | 'none';
	status: 'unconfigured' | 'untested' | 'connected' | 'error' | 'unavailable';
	message?: string;
	lastTestedAt?: string;
	models: ProviderModel[];
	defaultModelId: string;
	enabled: boolean;
	generationSupported: boolean;
}
export interface ProviderSettingsView {
	ok: true;
	revision: number;
	providers: ProviderView[];
	defaultProviderId: ProviderId;
	defaultModelId: string;
}
export const PROVIDER_CATALOG: ReadonlyArray<{
	id: ProviderId;
	label: string;
	category: ProviderCategory;
	models: ProviderModel[];
}> = [
	{
		id: 'fal',
		label: 'fal',
		category: 'video',
		models: [
			{
				id: 'fal-ai/kling-video/v3/pro/image-to-video',
				label: 'Kling 3 Pro',
				kind: 'video',
				durations: Array.from({ length: 13 }, (_, i) => i + 3),
				resolutions: ['1080p'],
				generationSupported: true,
				docsUrl: 'https://fal.ai/models/fal-ai/kling-video/v3/pro/image-to-video/api'
			},
			{
				id: 'fal-ai/veo3.1/fast/image-to-video',
				label: 'Veo 3.1 Fast',
				kind: 'video',
				durations: [4, 6, 8],
				resolutions: ['720p'],
				generationSupported: true,
				docsUrl: 'https://fal.ai/models/fal-ai/veo3.1/fast/image-to-video/api'
			},
			{
				id: 'alibaba/wan-3.0/image-to-video',
				label: 'Wan 3',
				kind: 'video',
				durations: Array.from({ length: 29 }, (_, i) => i + 2),
				resolutions: ['480p', '720p', '1080p'],
				generationSupported: true,
				docsUrl: 'https://fal.ai/models/alibaba/wan-3.0/image-to-video/api'
			},
			{
				id: 'fal-ai/ltx-2.3/image-to-video',
				label: 'LTX 2.3 Pro',
				kind: 'video',
				durations: [6, 8, 10],
				resolutions: ['1080p', '1440p', '2160p'],
				generationSupported: true,
				docsUrl: 'https://fal.ai/models/fal-ai/ltx-2.3/image-to-video/api'
			}
		]
	},
	{ id: 'comfy', label: 'Comfy Cloud', category: 'video', models: [] },
	{
		id: 'runway',
		label: 'Runway',
		category: 'video',
		models: [
			{
				id: 'gen4.5',
				label: 'Gen-4.5',
				kind: 'video',
				durations: [2, 3, 4, 5, 6, 7, 8, 9, 10],
				resolutions: ['720p'],
				generationSupported: false,
				docsUrl: 'https://docs.dev.runwayml.com/api/'
			},
			{
				id: 'gen4_turbo',
				label: 'Gen-4 Turbo',
				kind: 'video',
				durations: [5, 10],
				resolutions: ['720p'],
				generationSupported: false,
				docsUrl: 'https://docs.dev.runwayml.com/api/'
			}
		]
	},
	{
		id: 'kling',
		label: 'Kling direct',
		category: 'video',
		models: [
			{
				id: 'kling-3.0',
				label: 'Kling 3',
				kind: 'video',
				durations: Array.from({ length: 13 }, (_, i) => i + 3),
				resolutions: ['720p', '1080p', '4K'],
				generationSupported: false,
				docsUrl: 'https://kling.ai/document-api/api/video/3-0-omni/image-to-video'
			},
			{
				id: 'kling-4.0',
				label: 'Kling 4',
				kind: 'video',
				durations: [],
				resolutions: [],
				generationSupported: false,
				docsUrl: 'https://kling.ai/document-api/api/video/4-0'
			}
		]
	},
	{
		id: 'replicate',
		label: 'Replicate',
		category: 'video',
		models: [
			{
				id: 'kwaivgi/kling-v3-video',
				label: 'Kling 3',
				kind: 'video',
				durations: [],
				resolutions: [],
				generationSupported: false,
				docsUrl: 'https://replicate.com/kwaivgi/kling-v3-video'
			},
			{
				id: 'google/veo-3.1',
				label: 'Veo 3.1',
				kind: 'video',
				durations: [],
				resolutions: [],
				generationSupported: false,
				docsUrl: 'https://replicate.com/google/veo-3.1'
			},
			{
				id: 'alibaba/wan-3',
				label: 'Wan 3',
				kind: 'video',
				durations: [],
				resolutions: [],
				generationSupported: false,
				docsUrl: 'https://replicate.com/alibaba/wan-3'
			}
		]
	},
	{
		id: 'openrouter',
		label: 'OpenRouter (SIGNAL AI)',
		category: 'ai',
		models: [
			{
				id: 'anthropic/claude-3.5-sonnet',
				label: 'Claude 3.5 Sonnet',
				kind: 'ai',
				durations: [],
				resolutions: [],
				generationSupported: false,
				docsUrl: 'https://openrouter.ai/models'
			},
			{
				id: 'google/gemini-2.5-flash',
				label: 'Gemini 2.5 Flash',
				kind: 'ai',
				durations: [],
				resolutions: [],
				generationSupported: false,
				docsUrl: 'https://openrouter.ai/models'
			}
		]
	},
	{
		id: 'anthropic',
		label: 'Anthropic (SIGNAL AI)',
		category: 'ai',
		models: [
			{
				id: 'claude-3-5-sonnet-latest',
				label: 'Claude 3.5 Sonnet',
				kind: 'ai',
				durations: [],
				resolutions: [],
				generationSupported: false,
				docsUrl: 'https://docs.anthropic.com/'
			}
		]
	},
	{
		id: 'openai',
		label: 'OpenAI (SIGNAL AI)',
		category: 'ai',
		models: [
			{
				id: 'gpt-4o-mini',
				label: 'GPT-4o mini',
				kind: 'ai',
				durations: [],
				resolutions: [],
				generationSupported: false,
				docsUrl: 'https://platform.openai.com/docs'
			}
		]
	},
	{
		id: 'exa',
		label: 'Exa Search (Research Monster)',
		category: 'research',
		models: []
	},
	{
		id: 'jina',
		label: 'Jina Reader & Search',
		category: 'research',
		models: []
	},
	{
		id: 'voyage',
		label: 'Voyage Embeddings',
		category: 'research',
		models: []
	}
];
export function isProviderId(value: unknown): value is ProviderId {
	return PROVIDER_CATALOG.some((provider) => provider.id === value);
}
