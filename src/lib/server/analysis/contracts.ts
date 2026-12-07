// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

export const SHA256_PATTERN = /^[a-f0-9]{64}$/;

export const technicalReportSchema = z.object({
	durationSeconds: z.number().finite().nonnegative(),
	width: z.number().int().positive(),
	height: z.number().int().positive(),
	fps: z.number().finite().positive(),
	videoCodec: z.string().min(1),
	audioCodec: z.string().min(1).optional(),
	audioChannels: z.number().int().positive().optional(),
	loudnessLufs: z.number().finite().optional(),
	truePeakDbfs: z.number().finite().optional(),
	blackFrames: z.number().int().nonnegative().optional()
});
export type TechnicalReport = z.infer<typeof technicalReportSchema>;

export const safetyStatusSchema = z.enum(['clear', 'needs_review', 'blocked']);
export type SafetyStatus = z.infer<typeof safetyStatusSchema>;

export const safetyVerdictSchema = z.object({
	status: safetyStatusSchema,
	confidence: z.number().finite().min(0).max(1),
	categories: z.array(z.string().min(1)),
	provider: z.string().min(1),
	modelVersion: z.string().min(1).optional(),
	reasons: z.array(z.string().min(1)).optional()
});
export type SafetyVerdict = z.infer<typeof safetyVerdictSchema>;

export const analysisRecordSchema = z.object({
	sha256: z.string().regex(SHA256_PATTERN),
	path: z.string().min(1),
	technical: technicalReportSchema,
	safety: safetyVerdictSchema,
	analyzedAt: z.iso.datetime()
});
export type AnalysisRecord = z.infer<typeof analysisRecordSchema>;

export function parseTechnicalReport(value: unknown): TechnicalReport {
	const parsed = technicalReportSchema.safeParse(value);
	if (!parsed.success) throw new Error('analysis_probe_invalid');
	return parsed.data;
}

export function parseSafetyVerdict(value: unknown): SafetyVerdict {
	const parsed = safetyVerdictSchema.safeParse(value);
	if (!parsed.success) throw new Error('analysis_verdict_invalid');
	return parsed.data;
}

export function parseAnalysisRecord(value: unknown): AnalysisRecord {
	const parsed = analysisRecordSchema.safeParse(value);
	if (!parsed.success) throw new Error('analysis_record_invalid');
	return parsed.data;
}
