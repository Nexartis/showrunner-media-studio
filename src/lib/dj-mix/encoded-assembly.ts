// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const fileBinding = z.object({
	filePath: z
		.string()
		.min(1)
		.max(4096)
		.refine((path) => !path.includes('\0') && !/[\r\n]/u.test(path)),
	sha256
});
const frame = z.number().int().min(0).max(432000);

export const encodedAssemblySchema = z
	.object({
		schema: z.literal('aimvs-dj-mix-encoded-assembly/v1'),
		parentRevision: z.object({
			projectId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/u),
			revision: z.number().int().positive(),
			sha256
		}),
		editEvidence: fileBinding,
		programAudioSha256: sha256,
		soundtrack: fileBinding,
		parts: z
			.array(
				fileBinding.extend({
					id: z.string().min(1).max(128),
					startFrame: frame,
					endFrame: frame
				})
			)
			.min(2)
			.max(1000),
		frameCount: frame.positive(),
		fps: z.number().int().min(1).max(60),
		title: z.string().min(1).max(200),
		expectedSha256: sha256.optional()
	})
	.superRefine((assembly, ctx) => {
		const ids = new Set<string>();
		let cursor = 0;
		for (const [index, part] of assembly.parts.entries()) {
			if (ids.has(part.id) || part.startFrame !== cursor || part.endFrame <= part.startFrame)
				ctx.addIssue({
					code: 'custom',
					path: ['parts', index],
					message: 'Picture parts must have distinct ids and contiguous, nonempty frame ranges.'
				});
			ids.add(part.id);
			cursor = part.endFrame;
		}
		if (cursor !== assembly.frameCount)
			ctx.addIssue({
				code: 'custom',
				path: ['frameCount'],
				message: 'Picture parts must cover the complete program frame clock.'
			});
	});

export type EncodedAssembly = z.infer<typeof encodedAssemblySchema>;
