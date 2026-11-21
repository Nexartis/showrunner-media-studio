// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';
import { musicalContextSchema } from './provenance';
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const identifier = z.string().min(1).max(300);
const jsonObject = z
	.record(z.string(), z.unknown())
	.refine((value) => JSON.stringify(value).length <= 200000, 'Metadata exceeds size limit');
function secretFree(value: unknown): boolean {
	if (Array.isArray(value)) return value.every(secretFree);
	if (value && typeof value === 'object')
		return Object.entries(value).every(
			([key, item]) =>
				!/(?:api.?key|authorization|credential|password|access.?token|secret)/i.test(key) &&
				secretFree(item)
		);
	return true;
}
export const visualRecipeSchema = z
	.object({
		prompt: z.string().max(20000),
		negativePrompt: z.string().max(20000),
		providerId: identifier,
		modelId: identifier,
		workflowId: identifier.optional(),
		workflowSha256: sha256.optional(),
		seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
		parameters: jsonObject.optional()
	})
	.strict()
	.refine(secretFree, 'Credentials do not belong in visual recipes');
export type VisualRecipe = z.infer<typeof visualRecipeSchema>;
const versionSchema = z.object({
	id: identifier,
	sha256: sha256.optional(),
	durationSeconds: z.number().nonnegative().optional(),
	audioAvailable: z.boolean().optional()
});
export const libraryTrackSnapshotSchema = z.object({
	musicalContext: musicalContextSchema.optional(),
	title: z.string().max(1000),
	artist: z.string().max(1000),
	genre: z.string().max(1000),
	bpm: z.number().optional(),
	key: z.string().max(100).optional(),
	metadataSources: z.record(z.string(), z.string()),
	prompt: z.string().max(100000),
	lyrics: z.string().max(200000),
	generationProvenance: jsonObject,
	redactedMetadataPaths: z.array(z.string()),
	visualRecipe: visualRecipeSchema.optional(),
	selectedVersionId: identifier,
	versions: z.array(versionSchema).max(500)
});
export const libraryTrackRefSchema = z
	.object({
		libraryId: z.literal('solunaria-local'),
		trackId: identifier,
		versionId: identifier,
		sourceSha256: sha256,
		sourceRevision: z.number().int().nonnegative(),
		snapshotSha256: sha256,
		snapshot: libraryTrackSnapshotSchema
	})
	.superRefine((value, context) => {
		const musical = value.snapshot.musicalContext;
		if (
			musical &&
			(musical.versionId !== value.versionId || musical.sourceSha256 !== value.sourceSha256)
		)
			context.addIssue({
				code: 'custom',
				path: ['snapshot', 'musicalContext'],
				message: 'Musical context must bind the exact linked audio version and hash'
			});
	});
export type LibraryTrackRef = z.infer<typeof libraryTrackRefSchema>;
export interface LibraryTrack extends z.infer<typeof libraryTrackSnapshotSchema> {
	id: string;
	revision: number;
	visualRecipe?: VisualRecipe;
	reference?: LibraryTrackRef;
	linkStatus: 'resolved' | 'unavailable';
	linkMessage?: string;
}
export interface LibraryCatalogView {
	ok: true;
	libraryId: 'solunaria-local';
	catalogVersion: string;
	catalogSha256: string;
	tracks: LibraryTrack[];
	total: number;
}
export function resolveVisualRecipe(input: {
	trackOverride?: VisualRecipe;
	libraryRecipe?: VisualRecipe;
	projectDefault?: VisualRecipe;
}): {
	source: 'track-override' | 'library-track' | 'project-default' | 'none';
	recipe?: VisualRecipe;
} {
	if (input.trackOverride) return { source: 'track-override', recipe: input.trackOverride };
	if (input.libraryRecipe) return { source: 'library-track', recipe: input.libraryRecipe };
	if (input.projectDefault) return { source: 'project-default', recipe: input.projectDefault };
	return { source: 'none' };
}

export interface VisualRecipeContext {
	track?: {
		title?: string;
		artist?: string;
		genre?: string;
		bpm?: number;
		key?: string;
		musicPrompt?: string;
		lyrics?: string;
	};
	project?: { title?: string };
}
export function compileVisualRecipe(input: { recipe: VisualRecipe } & VisualRecipeContext): {
	ok: boolean;
	prompt?: string;
	negativePrompt?: string;
	bindings: Record<string, string | number>;
	warnings: string[];
	errors: string[];
} {
	const bindings: Record<string, string | number> = {},
		warnings: string[] = [],
		errors: string[] = [];
	const values: Record<string, string | number | undefined> = {
		'track.title': input.track?.title,
		'track.artist': input.track?.artist,
		'track.genre': input.track?.genre,
		'track.bpm': input.track?.bpm,
		'track.key': input.track?.key,
		'track.musicPrompt': input.track?.musicPrompt,
		'track.lyrics': input.track?.lyrics,
		'project.title': input.project?.title
	};
	function compile(text: string) {
		if (text.replace(/{{\s*[^{}]+?\s*}}/g, '').includes('{{'))
			errors.push('Malformed template binding');
		return text.replace(/{{\s*([^{}]+?)\s*}}/g, (_match, raw: string) => {
			const token = raw.trim();
			if (!(token in values)) {
				errors.push('Unknown template binding: ' + token);
				return '';
			}
			const value = values[token];
			if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
				errors.push('Missing template binding: ' + token);
				return '';
			}
			bindings[token] = value;
			return String(value);
		});
	}
	const prompt = compile(input.recipe.prompt),
		negativePrompt = compile(input.recipe.negativePrompt);
	if (!prompt.trim()) errors.push('A non-empty visual prompt is required');
	return errors.length
		? { ok: false, bindings, warnings, errors: [...new Set(errors)] }
		: { ok: true, prompt, negativePrompt, bindings, warnings, errors: [] };
}
