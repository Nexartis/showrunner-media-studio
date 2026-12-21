// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Server service for The SoundRoom branding profile detection, automated 10s
// Intro/Outro card generation into Compilations, and duplicate-safe optional
// card attachment for long (>6 minute) SoundRoom sets.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';

import {
	attachSoundRoomCardsToVideo,
	attachSoundRoomCardsToVideoAsync,
	detectExistingSoundRoomIntroOutro,
	renderSoundRoomCard,
	renderSoundRoomCardAsync,
	resolveSoundRoomCardAssets
} from '../../../scripts/render-soundroom-cards.mjs';
import {
	SOUNDROOM_LOWER_THIRD_MAX_DURATION_SECONDS,
	probeVideo
} from '../../../scripts/brand-showrunner-video.mjs';
import { scanIncomingVideos } from './branding-inventory';
import {
	openBrandingReviewStore,
	resolveBrandingDatabasePath,
	type BrandingReviewRecord
} from './branding-reviews';
import { resolveDesktopIntakeRoot } from './local-showrunner-session';
import { workstationStateDir } from './working-storage-plan.ts';

function readReviewBySha(sourceSha256: string): BrandingReviewRecord | null {
	const store = openBrandingReviewStore(resolveBrandingDatabasePath());
	try {
		return store.get(sourceSha256);
	} finally {
		store.close();
	}
}

function readAllReviews(): BrandingReviewRecord[] {
	const store = openBrandingReviewStore(resolveBrandingDatabasePath());
	try {
		return store.list();
	} finally {
		store.close();
	}
}

export const SOUNDROOM_CARDS_MIN_DURATION_SECONDS = SOUNDROOM_LOWER_THIRD_MAX_DURATION_SECONDS; // 360s (6 min)
export const SOUNDROOM_CARDS_DIR_NAME = '_branded_soundroom_cards';
export const SOUNDROOM_SLUGS = new Set(['ot89', 'the-sound-room', 'thesoundroom', 'soundroom']);

export interface SoundRoomSourceHint {
	sourceHost?: string | null;
	sourcePath?: string | null;
	sourceUrl?: string | null;
	showrunnerSlug?: string | null;
	template?: string | null;
}

/**
 * Determine whether an intake item belongs to The SoundRoom Showrunner
 * (`upload.thesoundroom.link`, `thesoundroom.link`, slug `ot89`, or explicit
 * `soundroom-standard` template).
 */
export function isSoundRoomSource(hint: SoundRoomSourceHint): boolean {
	if (hint.template?.trim() === 'soundroom-standard') return true;
	const slug = hint.showrunnerSlug?.trim().toLowerCase() ?? '';
	if (slug && SOUNDROOM_SLUGS.has(slug)) return true;
	const host = hint.sourceHost?.trim().toLowerCase() ?? '';
	if (host && /(?:^|\.)thesoundroom\.link$/iu.test(host)) return true;
	const url = hint.sourceUrl?.trim().toLowerCase() ?? '';
	if (url && /thesoundroom\.link/iu.test(url)) return true;
	const pathStr = hint.sourcePath?.toLowerCase() ?? '';
	if (pathStr && /(?:^|[\\/])(?:upload\.)?thesoundroom\.link(?:[\\/]|$)/iu.test(pathStr)) {
		return true;
	}
	return false;
}

export function resolveSoundRoomEnv(): Record<string, string | undefined> {
	const intakeRoot = resolveDesktopIntakeRoot();
	const brandAssetsDir = join(workstationStateDir(intakeRoot), 'brand-assets');
	return {
		...process.env,
		SHOWRUNNER_BRAND_ASSETS_DIR: brandAssetsDir
	};
}

export function resolveSoundRoomWatermarkOnWorkstation(): string | null {
	const env = resolveSoundRoomEnv();
	const runtimeRoot = env.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const candidates = [
		...(env.SHOWRUNNER_SOUNDROOM_WATERMARK_PATH?.trim()
			? [env.SHOWRUNNER_SOUNDROOM_WATERMARK_PATH.trim()]
			: []),
		...(env.SHOWRUNNER_BRAND_ASSETS_DIR
			? [join(env.SHOWRUNNER_BRAND_ASSETS_DIR, 'soundroom', 'soundroom-watermark.png')]
			: []),
		...(runtimeRoot
			? [join(runtimeRoot, 'static', 'assets', 'soundroom', 'soundroom-watermark.png')]
			: []),
		join(process.cwd(), 'static', 'assets', 'soundroom', 'soundroom-watermark.png')
	];
	return candidates.find((p) => existsSync(p)) ?? null;
}

function safeFileSegment(value: string, fallback: string): string {
	const cleaned = value
		.replace(/[<>:"/\\|?*\p{Cc}]+/gu, ' ')
		.replace(/\s+/gu, ' ')
		.trim()
		.slice(0, 80);
	return cleaned || fallback;
}

export interface SoundRoomCardMetaSidecar {
	schema: 'aimvs-soundroom-card/v1';
	kind: 'intro' | 'outro';
	title: string;
	creatorName: string;
	creatorDid?: string | null;
	handles: string;
	subtitle: string;
	sourceSha256: string;
	sourceTitle: string;
	signature: string;
	generatedAt: string;
}

export interface SoundRoomCardsResult {
	ok: boolean;
	status: 'generated' | 'reused' | 'skipped_under_6_minutes' | 'skipped_duplicate_attach';
	sourceSha256: string;
	durationSeconds: number;
	introFile?: string;
	outroFile?: string;
	introTitle?: string;
	outroTitle?: string;
	attachedFile?: string | null;
	attachSkippedReason?: string | null;
	detection?: ReturnType<typeof detectExistingSoundRoomIntroOutro>;
	message: string;
}

function cardSignature(input: {
	sourceSha256: string;
	creator: string;
	title: string;
	handles: string;
	subtitle: string;
}): string {
	return createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 16);
}

/**
 * Resolve a stored review or UI source path (which may be root-relative to the
 * intake root, e.g. `thesoundroom.link/2026-12-07/file.mp4`, or absolute) safely
 * onto disk, preventing relative path traversal outside `intakeRoot`.
 */
export function resolveSoundRoomSourcePath(
	candidate: string | null | undefined,
	intakeRoot: string
): string | null {
	const raw = candidate?.trim();
	if (!raw) return null;
	if (isAbsolute(raw)) {
		const abs = resolve(raw);
		return existsSync(abs) ? abs : null;
	}
	const canonicalRoot = resolve(intakeRoot);
	const resolved = resolve(canonicalRoot, raw);
	const rel = relative(canonicalRoot, resolved);
	if (rel.startsWith('..') || isAbsolute(rel)) {
		return null;
	}
	return existsSync(resolved) ? resolved : null;
}

export interface EnsureSoundRoomCardsInput {
	sourceSha256: string;
	sourcePath?: string | null;
	brandedOutputPath?: string | null;
	title?: string | null;
	artist?: string | null;
	handle?: string | null;
	subtitle?: string | null;
	attach?: boolean;
	force?: boolean;
}

function prepareSoundRoomCardsContext(input: EnsureSoundRoomCardsInput) {
	const intakeRoot = resolveDesktopIntakeRoot();
	const review = readReviewBySha(input.sourceSha256);

	const env = resolveSoundRoomEnv();
	const assets = resolveSoundRoomCardAssets(env);
	if (!assets.backgroundVideo || !assets.emblemOverlay) {
		throw new Error('soundroom_card_assets_missing: install Noir Bar loop and 1080p overlay first');
	}

	let sourceCandidate =
		resolveSoundRoomSourcePath(input.brandedOutputPath, intakeRoot) ??
		resolveSoundRoomSourcePath(input.sourcePath, intakeRoot) ??
		resolveSoundRoomSourcePath(review?.sourcePath, intakeRoot);

	let inventoryMatch: ReturnType<typeof scanIncomingVideos>['items'][number] | null = null;
	if (!sourceCandidate) {
		try {
			const scanned = scanIncomingVideos(intakeRoot, { brandedPaths: new Map() });
			inventoryMatch =
				scanned.items.find((item) => item.sourceSha256 === input.sourceSha256) ?? null;
			if (inventoryMatch && existsSync(inventoryMatch.filePath)) {
				sourceCandidate = inventoryMatch.filePath;
			}
		} catch {
			// Fall through to explicit refusal below.
		}
	}

	if (!sourceCandidate) {
		if (!review && !input.sourcePath) {
			throw new Error(`soundroom_review_not_found: ${input.sourceSha256}`);
		}
		throw new Error(
			`soundroom_source_not_on_disk: ${input.sourcePath ?? review?.sourcePath ?? input.sourceSha256}`
		);
	}

	const probe = probeVideo(sourceCandidate);
	const durationSeconds = probe.durationSeconds;

	const creator =
		input.artist?.trim() ||
		review?.artist.trim() ||
		inventoryMatch?.label.artist?.trim() ||
		'Unknown Creator';
	const title =
		input.title?.trim() ||
		review?.title.trim() ||
		inventoryMatch?.label.title?.trim() ||
		basename(sourceCandidate, extname(sourceCandidate));
	const handles =
		typeof input.handle === 'string'
			? input.handle.trim()
			: (review?.handle.trim() ?? inventoryMatch?.label.handle?.trim() ?? '');
	const subtitle = String(input.subtitle ?? '').trim();
	const sig = cardSignature({
		sourceSha256: input.sourceSha256,
		creator,
		title,
		handles,
		subtitle
	});

	const cardsDir = join(intakeRoot, SOUNDROOM_CARDS_DIR_NAME);
	mkdirSync(cardsDir, { recursive: true });

	const shortSha = input.sourceSha256.slice(0, 8);
	const safeCreator = safeFileSegment(creator, 'Creator');
	const safeTitle = safeFileSegment(title, 'Set');
	const introDisplayTitle = `Intro - ${safeCreator} - ${safeTitle}`;
	const outroDisplayTitle = `Outro - ${safeCreator} - ${safeTitle}`;
	const introFile = join(cardsDir, `${introDisplayTitle}__${shortSha}.mp4`);
	const outroFile = join(cardsDir, `${outroDisplayTitle}__${shortSha}.mp4`);
	const introMetaPath = `${introFile}.soundroom-card.json`;
	const outroMetaPath = `${outroFile}.soundroom-card.json`;

	const existingSigMatches = (() => {
		if (input.force || !existsSync(introFile) || !existsSync(outroFile)) return false;
		if (!existsSync(introMetaPath) || !existsSync(outroMetaPath)) return false;
		try {
			const im = JSON.parse(readFileSync(introMetaPath, 'utf8')) as SoundRoomCardMetaSidecar;
			const om = JSON.parse(readFileSync(outroMetaPath, 'utf8')) as SoundRoomCardMetaSidecar;
			return im.signature === sig && om.signature === sig;
		} catch {
			return false;
		}
	})();

	return {
		sourceSha256: input.sourceSha256,
		sourceCandidate,
		durationSeconds,
		env,
		creator,
		title,
		handles,
		subtitle,
		sig,
		cardsDir,
		introDisplayTitle,
		outroDisplayTitle,
		introFile,
		outroFile,
		introMetaPath,
		outroMetaPath,
		existingSigMatches
	};
}

function writeCardMetaSidecars(ctx: ReturnType<typeof prepareSoundRoomCardsContext>): void {
	const nowIso = new Date().toISOString();
	const baseMeta = {
		schema: 'aimvs-soundroom-card/v1' as const,
		creatorName: ctx.creator,
		handles: ctx.handles,
		subtitle: ctx.subtitle,
		sourceSha256: ctx.sourceSha256,
		sourceTitle: ctx.title,
		signature: ctx.sig,
		generatedAt: nowIso
	};
	writeFileSync(
		ctx.introMetaPath,
		JSON.stringify({ ...baseMeta, kind: 'intro', title: ctx.introDisplayTitle }, null, 2)
	);
	writeFileSync(
		ctx.outroMetaPath,
		JSON.stringify({ ...baseMeta, kind: 'outro', title: ctx.outroDisplayTitle }, null, 2)
	);
}

function buildSoundRoomCardsResult(
	ctx: ReturnType<typeof prepareSoundRoomCardsContext>,
	status: SoundRoomCardsResult['status'],
	detection: ReturnType<typeof detectExistingSoundRoomIntroOutro>,
	attachedFile: string | null,
	attachSkippedReason: string | null
): SoundRoomCardsResult {
	return {
		ok: true,
		status,
		sourceSha256: ctx.sourceSha256,
		durationSeconds: ctx.durationSeconds,
		introFile: ctx.introFile,
		outroFile: ctx.outroFile,
		introTitle: ctx.introDisplayTitle,
		outroTitle: ctx.outroDisplayTitle,
		attachedFile,
		attachSkippedReason,
		detection,
		message:
			status === 'skipped_duplicate_attach'
				? `Separate Intro & Outro ready; skipped attaching because this set already contains a SoundRoom intro/outro (${detection.reason}).`
				: attachedFile
					? `Generated Intro & Outro cards and attached them to ${basename(attachedFile)}.`
					: status === 'reused'
						? `Reused existing 10s Intro & Outro cards in Compilations (${ctx.introDisplayTitle} / ${ctx.outroDisplayTitle}).`
						: `Generated separate 10s Intro & Outro cards for Compilations (${ctx.introDisplayTitle} / ${ctx.outroDisplayTitle}).`
	};
}

/**
 * Generate separate 10-second Intro & Outro cards in `_branded_soundroom_cards/`
 * (auto-ingested into Compilations) for a SoundRoom video > 6 minutes, with
 * automatic attachment OFF by default (`attach = false`) and duplicate-prevention
 * whenever `attach = true`.
 */
export function ensureSoundRoomCardsForReview(
	input: EnsureSoundRoomCardsInput
): SoundRoomCardsResult {
	const ctx = prepareSoundRoomCardsContext(input);

	if (ctx.durationSeconds <= SOUNDROOM_CARDS_MIN_DURATION_SECONDS && !input.force) {
		return {
			ok: true,
			status: 'skipped_under_6_minutes',
			sourceSha256: ctx.sourceSha256,
			durationSeconds: ctx.durationSeconds,
			message: `Skipped automatic Intro/Outro (${Math.round(ctx.durationSeconds)}s <= 6m cutoff).`
		};
	}

	let status: SoundRoomCardsResult['status'] = 'reused';
	if (!ctx.existingSigMatches) {
		renderSoundRoomCard({
			kind: 'intro',
			outputFile: ctx.introFile,
			creator: ctx.creator,
			title: ctx.title,
			handles: ctx.handles,
			subtitle: ctx.subtitle,
			sourceSha256: ctx.sourceSha256,
			env: ctx.env
		});
		renderSoundRoomCard({
			kind: 'outro',
			outputFile: ctx.outroFile,
			creator: ctx.creator,
			title: ctx.title,
			handles: ctx.handles,
			subtitle: ctx.subtitle,
			sourceSha256: ctx.sourceSha256,
			env: ctx.env
		});
		writeCardMetaSidecars(ctx);
		status = 'generated';
	}

	const detection = detectExistingSoundRoomIntroOutro(ctx.sourceCandidate, ctx.env);
	let attachedFile: string | null = null;
	let attachSkippedReason: string | null = null;

	if (input.attach) {
		const attachBase = basename(ctx.sourceCandidate, extname(ctx.sourceCandidate)).replace(
			/__soundroom-with-cards$/iu,
			''
		);
		const attachTarget = join(ctx.cardsDir, `${attachBase}__soundroom-with-cards.mp4`);
		const attachResult = attachSoundRoomCardsToVideo({
			source: ctx.sourceCandidate,
			introFile: ctx.introFile,
			outroFile: ctx.outroFile,
			outputFile: attachTarget,
			force: Boolean(input.force),
			env: ctx.env
		});
		if (attachResult.skipped) {
			status = 'skipped_duplicate_attach';
			attachSkippedReason = attachResult.reason ?? 'duplicate_intro_outro_prevented';
		} else if (attachResult.outputFile) {
			attachedFile = attachResult.outputFile;
		}
	}

	return buildSoundRoomCardsResult(ctx, status, detection, attachedFile, attachSkippedReason);
}

/**
 * Non-blocking async variant for Studio HTTP routes so FFmpeg card rendering and
 * long-set attachment never stall the SvelteKit/Node event loop.
 */
export async function ensureSoundRoomCardsForReviewAsync(
	input: EnsureSoundRoomCardsInput
): Promise<SoundRoomCardsResult> {
	const ctx = prepareSoundRoomCardsContext(input);

	if (ctx.durationSeconds <= SOUNDROOM_CARDS_MIN_DURATION_SECONDS && !input.force) {
		return {
			ok: true,
			status: 'skipped_under_6_minutes',
			sourceSha256: ctx.sourceSha256,
			durationSeconds: ctx.durationSeconds,
			message: `Skipped automatic Intro/Outro (${Math.round(ctx.durationSeconds)}s <= 6m cutoff).`
		};
	}

	let status: SoundRoomCardsResult['status'] = 'reused';
	if (!ctx.existingSigMatches) {
		await renderSoundRoomCardAsync({
			kind: 'intro',
			outputFile: ctx.introFile,
			creator: ctx.creator,
			title: ctx.title,
			handles: ctx.handles,
			subtitle: ctx.subtitle,
			sourceSha256: ctx.sourceSha256,
			env: ctx.env
		});
		await renderSoundRoomCardAsync({
			kind: 'outro',
			outputFile: ctx.outroFile,
			creator: ctx.creator,
			title: ctx.title,
			handles: ctx.handles,
			subtitle: ctx.subtitle,
			sourceSha256: ctx.sourceSha256,
			env: ctx.env
		});
		writeCardMetaSidecars(ctx);
		status = 'generated';
	}

	const detection = detectExistingSoundRoomIntroOutro(ctx.sourceCandidate, ctx.env);
	let attachedFile: string | null = null;
	let attachSkippedReason: string | null = null;

	if (input.attach) {
		const attachBase = basename(ctx.sourceCandidate, extname(ctx.sourceCandidate)).replace(
			/__soundroom-with-cards$/iu,
			''
		);
		const attachTarget = join(ctx.cardsDir, `${attachBase}__soundroom-with-cards.mp4`);
		const attachResult = await attachSoundRoomCardsToVideoAsync({
			source: ctx.sourceCandidate,
			introFile: ctx.introFile,
			outroFile: ctx.outroFile,
			outputFile: attachTarget,
			force: Boolean(input.force),
			env: ctx.env
		});
		if (attachResult.skipped) {
			status = 'skipped_duplicate_attach';
			attachSkippedReason = attachResult.reason ?? 'duplicate_intro_outro_prevented';
		} else if (attachResult.outputFile) {
			attachedFile = attachResult.outputFile;
		}
	}

	return buildSoundRoomCardsResult(ctx, status, detection, attachedFile, attachSkippedReason);
}

/**
 * Inspect whether a review row already has generated SoundRoom cards and whether
 * the underlying video already has an intro/outro baked in.
 */
export function inspectSoundRoomCardsForReview(sourceSha256: string) {
	const review = readReviewBySha(sourceSha256);
	if (!review) return null;
	const intakeRoot = resolveDesktopIntakeRoot();
	const cardsDir = join(intakeRoot, SOUNDROOM_CARDS_DIR_NAME);
	const shortSha = review.sourceSha256.slice(0, 8);
	const creator = review.artist.trim() || 'Creator';
	const title = review.title.trim() || 'Set';
	const introDisplayTitle = `Intro - ${safeFileSegment(creator, 'Creator')} - ${safeFileSegment(title, 'Set')}`;
	const outroDisplayTitle = `Outro - ${safeFileSegment(creator, 'Creator')} - ${safeFileSegment(title, 'Set')}`;
	const introFile = join(cardsDir, `${introDisplayTitle}__${shortSha}.mp4`);
	const outroFile = join(cardsDir, `${outroDisplayTitle}__${shortSha}.mp4`);
	const env = resolveSoundRoomEnv();
	const resolvedSource = resolveSoundRoomSourcePath(review.sourcePath, intakeRoot);
	const detection = resolvedSource ? detectExistingSoundRoomIntroOutro(resolvedSource, env) : null;
	return {
		sourceSha256: review.sourceSha256,
		introExists: existsSync(introFile),
		outroExists: existsSync(outroFile),
		introFile: existsSync(introFile) ? introFile : null,
		outroFile: existsSync(outroFile) ? outroFile : null,
		introTitle: introDisplayTitle,
		outroTitle: outroDisplayTitle,
		detection
	};
}

/**
 * List all SoundRoom reviews eligible for >6m Intro/Outro cards.
 */
export function listSoundRoomEligibleReviews() {
	return readAllReviews().filter((row) =>
		isSoundRoomSource({ sourcePath: row.sourcePath, template: row.template })
	);
}
