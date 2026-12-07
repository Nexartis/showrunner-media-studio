// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	compileVisualRecipe,
	resolveVisualRecipe,
	visualRecipeSchema
} from '../../src/lib/dj-mix/visual-recipe';
const recipe = {
	prompt:
		'{{track.title}} by {{track.artist}} in {{track.key}}, {{track.bpm}} BPM. {{track.musicPrompt}} — {{project.title}}',
	negativePrompt: '{{track.lyrics}}',
	providerId: 'comfyui',
	modelId: 'registered'
};
describe('durable visual recipes', () => {
	it('whole track override takes precedence over library and project without field merging', () => {
		const override = { ...recipe, prompt: 'override', negativePrompt: '' };
		expect(
			resolveVisualRecipe({
				trackOverride: override,
				libraryRecipe: recipe,
				projectDefault: recipe
			})
		).toEqual({ source: 'track-override', recipe: override });
		expect(resolveVisualRecipe({ libraryRecipe: recipe, projectDefault: override }).source).toBe(
			'library-track'
		);
		expect(resolveVisualRecipe({ projectDefault: recipe }).source).toBe('project-default');
		expect(resolveVisualRecipe({}).source).toBe('none');
	});
	it('compiles exact known values and records all bindings without rewriting source music prompt', () => {
		const track = {
			title: 'Coast',
			artist: 'Solunaria',
			key: 'Am',
			bpm: 122,
			musicPrompt: 'Original {{unexpanded}}',
			lyrics: 'Words'
		};
		const result = compileVisualRecipe({ recipe, track, project: { title: 'First mix' } });
		expect(result.ok).toBe(true);
		expect(result.prompt).toContain('Original {{unexpanded}}');
		expect(result.bindings['track.bpm']).toBe(122);
		expect(track.musicPrompt).toBe('Original {{unexpanded}}');
	});
	it('unknown/missing or malformed requested bindings block compilation', () => {
		expect(compileVisualRecipe({ recipe }).ok).toBe(false);
		expect(
			compileVisualRecipe({ recipe: { ...recipe, prompt: '{{bad.token}}', negativePrompt: '' } })
				.errors[0]
		).toContain('Unknown');
		expect(
			compileVisualRecipe({ recipe: { ...recipe, prompt: '{{broken', negativePrompt: '' } }).ok
		).toBe(false);
	});
	it('plaintext works without metadata and secrets cannot persist as parameters', () => {
		expect(
			compileVisualRecipe({ recipe: { ...recipe, prompt: 'Golden coast', negativePrompt: '' } })
				.prompt
		).toBe('Golden coast');
		expect(
			visualRecipeSchema.safeParse({ ...recipe, parameters: { nested: { apiKey: 'private' } } })
				.success
		).toBe(false);
	});
});
