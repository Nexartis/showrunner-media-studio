/**
 * DJ Sets — v2 compilation builder (operator rules 2026-11-26).
 *
 *  - NEVER cut a source video short.
 *  - End at EXACTLY 30:00 by filling with bumpers, then a generated AIMVS
 *    bumper for any remainder.
 *  - 0.1 s pause between consecutive videos.
 *  - 0.5 s fade-out at the end and 0.5 s fade-in at the start of every video.
 *
 *   npx tsx scripts/dj-sets-build-compilations-v2.mts --plan-only
 *   npx tsx scripts/dj-sets-build-compilations-v2.mts --comp 1
 *   npx tsx scripts/dj-sets-build-compilations-v2.mts --all [--resume]
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	planCompilationFit,
	type CompilationFitPlan,
	type CompilationFitSegment
} from '../src/lib/dj-mix/compilation-fit.ts';
import { orderByThreads } from '../src/lib/dj-mix/threads.ts';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const COLLECTION =
	process.env.DJ_SETS_SOURCE ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/lunavega-root-2026-11-21-plus';
const BUMPERS =
	process.env.DJ_SETS_BUMPERS ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/_Bumpers';
const OUT = process.env.DJ_SETS_OUT ?? join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2');
const PLANS = join(OUT, 'plans');
const FPS = Number(process.env.DJ_SETS_FPS ?? 30);
const WIDTH = Number(process.env.DJ_SETS_WIDTH ?? 1920);
const HEIGHT = Number(process.env.DJ_SETS_HEIGHT ?? 1080);
const PAUSE_SECONDS = Number(process.env.DJ_SETS_PAUSE ?? 0.1);
const FADE_SECONDS = Number(process.env.DJ_SETS_FADE ?? 0.5);
const PAUSE_FRAMES = Math.round(PAUSE_SECONDS * FPS);
const VIDEO_ENCODER =
	process.env.DJ_SETS_VIDEO_ENCODER ?? (process.platform === 'darwin' ? 'h264_videotoolbox' : 'libx264');
const FALLBACK_FONT =
	['/System/Library/Fonts/Helvetica.ttc', '/usr/share/fonts/TTF/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'].find(
		(candidate) => existsSync(candidate)
	) ?? '';
const EXCLUDED_FILES = new Set(['DJSquircle_Wheel.mp4']);
const FORCED_PREMIERES = new Set([
	'BchCityAngel_Fire_To_Valhalla.mp4',
	'BchCityAngel_Extraodinary_Man.mp4',
	'NahPlaya_Just_Getting_Started.mp4',
	'Meaner_Christmas_Holler_byBonnie.mp4',
	'Meaner_Hoppity_Hop_Christmas.mp4'
]);

type Media = { id: string; path: string; durationSeconds: number; hasAudio: boolean; mtimeMs: number; premiere?: boolean; uploadedAt?: string; creatorName?: string; showrunnerTitle?: string; genre?: string; issues?: string[]; matched?: boolean };

async function probe(path: string): Promise<Media> {
	const { stdout } = await run('ffprobe', [
		'-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path
	]);
	const info = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
	const durationSeconds = Number(info.format?.duration ?? 0);
	if (!(durationSeconds > 0)) throw new Error(`unreadable duration: ${path}`);
	const fileStat = await stat(path);
	return {
		id: path,
		path,
		durationSeconds,
		hasAudio: (info.streams ?? []).some((stream) => stream.codec_type === 'audio'),
		mtimeMs: fileStat.mtimeMs
	};
}

async function listVideos(dir: string): Promise<string[]> {
	const { stdout } = await run('find', [
		dir, '-type', 'f', '(', '-iname', '*.mp4', '-o', '-iname', '*.mov', '-o', '-iname', '*.m4v', ')'
	]);
	return stdout.split('\n').filter(Boolean).filter((path) => !basename(path).startsWith('._')).sort();
}

async function probeAll(dir: string): Promise<Media[]> {
	const media: Media[] = [];
	for (const path of await listVideos(dir)) {
		try {
			media.push(await probe(path));
		} catch (error) {
			console.error(`skip ${path}: ${(error as Error).message}`);
		}
	}
	return media;
}

function framesOf(seconds: number): number {
	return Math.round(seconds * FPS);
}

/** Greedy no-trim partition: every clip stays whole; fitting is by frames. */
function showPlanMinutes(): number[] {
	const raw = process.env.DJ_SETS_SHOWS ?? '60,60,30,30,30,30';
	const minutes = raw
		.split(',')
		.map((value) => Number(value.trim()))
		.filter((value) => Number.isFinite(value) && value > 0);
	return minutes.length > 0 ? minutes : [30];
}

function reserveSecondsFor(targetSeconds: number): number {
	return targetSeconds >= 3600 ? 120 : 90;
}

function partition(
	clips: Media[],
	premiereNames: Set<string>,
	premiereExtraSeconds: number
): { shows: { minutes: number; clips: Media[]; isPremiere: boolean }[]; skipped: Media[]; leftover: Media[] } {
	const plan = showPlanMinutes();
	const premieres = clips.filter((clip) => premiereNames.has(basename(clip.path)));
	const others = clips.filter((clip) => !premiereNames.has(basename(clip.path)));
	let premiereMinutes: number | null = null;
	if (premieres.length > 0) {
		const total =
			premieres.reduce((sum, clip) => sum + clip.durationSeconds, 0) + premiereExtraSeconds;
		premiereMinutes =
			total <= 30 * 60 ? 30 : total <= 60 * 60 ? 60 : total <= 90 * 60 ? 90 : Math.ceil(total / 1800) * 30;
	}
	const otherPlan = [...plan];
	if (premiereMinutes !== null) {
		const idx = otherPlan.indexOf(premiereMinutes);
		if (idx >= 0) otherPlan.splice(idx, 1);
		else otherPlan.pop();
	}
	const bins = otherPlan
		.map((minutes) => ({
			minutes,
			targetFrames: minutes * 60 * FPS,
			cap: minutes * 60 * FPS - reserveSecondsFor(minutes * 60) * FPS,
			clips: [] as Media[],
			frames: 0,
			isPremiere: false
		})) as { minutes: number; targetFrames: number; cap: number; clips: Media[]; frames: number; isPremiere: boolean }[];
	if (premiereMinutes !== null) {
		const targetFrames = premiereMinutes * 60 * FPS;
		const cap = targetFrames - reserveSecondsFor(premiereMinutes * 60) * FPS;
		const frames =
			premieres.reduce((sum, clip) => sum + framesOf(clip.durationSeconds), 0) +
			PAUSE_FRAMES * Math.max(0, premieres.length - 1);
		bins.unshift({ minutes: premiereMinutes, targetFrames, cap, clips: [...premieres], frames, isPremiere: true });
	}
	bins.sort((left, right) => Number(right.isPremiere) - Number(left.isPremiere) || right.targetFrames - left.targetFrames);
	const maxCap = Math.max(...bins.map((bin) => bin.cap));
	const usable = others.filter((clip) => framesOf(clip.durationSeconds) <= maxCap);
	const skipped = others.filter((clip) => framesOf(clip.durationSeconds) > maxCap);
	const leftover: Media[] = [];
	const ordered = [...usable].sort(
		(left, right) => framesOf(right.durationSeconds) - framesOf(left.durationSeconds)
	);
	for (const clip of ordered) {
		const clipFrames = framesOf(clip.durationSeconds);
		let best = -1;
		let bestRemaining = Number.POSITIVE_INFINITY;
		for (let index = 0; index < bins.length; index += 1) {
			const used = bins[index].frames + (bins[index].clips.length > 0 ? PAUSE_FRAMES : 0);
			const remaining = bins[index].cap - used;
			if (remaining >= clipFrames && remaining < bestRemaining) {
				bestRemaining = remaining;
				best = index;
			}
		}
		if (best < 0) {
			leftover.push(clip);
			continue;
		}
		bins[best].frames += (bins[best].clips.length > 0 ? PAUSE_FRAMES : 0) + clipFrames;
		bins[best].clips.push(clip);
	}
	const shows = bins
		.filter((bin) => bin.clips.length > 0)
		.map((bin) => ({
			minutes: bin.minutes,
			isPremiere: bin.isPremiere,
			clips: orderByThreads(bin.clips.map((clip) => ({ ...clip, name: basename(clip.path) })))
		}));
	return { shows, skipped, leftover };
}

function buildPlan(
	index: number,
	clips: Media[],
	bumpers: Media[],
	targetSeconds: number,
	premiereClipIds: string[],
	worldPremiereBumperId: string | undefined,
	endBumperId: string | undefined
): CompilationFitPlan {
	return planCompilationFit({
		targetSeconds,
		fps: FPS,
		pauseSeconds: PAUSE_SECONDS,
		fadeSeconds: FADE_SECONDS,
		clips: clips.map((clip) => ({ id: clip.path, durationSeconds: clip.durationSeconds })),
		bumpers: bumpers.map((bumper) => ({ id: bumper.path, durationSeconds: bumper.durationSeconds })),
		premiereClipIds,
		worldPremiereBumperId,
		endBumperId
	});
}

async function normalizeVideo(
	source: Media,
	durationSeconds: number,
	outPath: string,
	extraPauseSeconds = 0
): Promise<void> {
	const total = durationSeconds + extraPauseSeconds;
	const fade = Math.min(FADE_SECONDS, durationSeconds / 2);
	const fadeOutStart = Math.max(0, durationSeconds - fade);
	const pad = extraPauseSeconds > 0 ? `,tpad=stop_mode=add:stop_duration=${extraPauseSeconds}` : '';
	const apad = extraPauseSeconds > 0 ? `,apad=pad_dur=${extraPauseSeconds}` : '';
	const args = ['-y', '-i', source.path];
	if (!source.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
	args.push(
		'-t', String(total),
		'-vf',
		`scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p,fade=t=in:st=0:d=${fade},fade=t=out:st=${fadeOutStart}:d=${fade}${pad}`,
		'-af', `afade=t=in:st=0:d=${fade},afade=t=out:st=${fadeOutStart}:d=${fade}${apad}`,
		'-c:v', VIDEO_ENCODER, '-b:v', '8M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	);
	await run('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 });
}

async function renderGenerated(
	durationSeconds: number,
	outPath: string,
	extraPauseSeconds = 0
): Promise<void> {
	const total = durationSeconds + extraPauseSeconds;
	const fade = Math.min(FADE_SECONDS, durationSeconds / 2);
	const pad = extraPauseSeconds > 0 ? `,tpad=stop_mode=add:stop_duration=${extraPauseSeconds}` : '';
	const fontArg = FALLBACK_FONT ? `fontfile=${FALLBACK_FONT}:` : '';
	const fadeFilter = `fade=t=in:st=0:d=${fade},fade=t=out:st=${Math.max(0, durationSeconds - fade)}:d=${fade}${pad}`;
	const logo = join(REPO, '.media-studio', 'brand', 'aimvc-logo.png');
	const base = [
		'-y',
		'-f', 'lavfi', '-i', `color=c=0x0b0d12:s=${WIDTH}x${HEIGHT}:r=${FPS}`,
		'-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'
	];
	const encode = [
		'-c:v', VIDEO_ENCODER, '-b:v', '8M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	];
	if (existsSync(logo)) {
		const filter =
			`[2:v]scale=900:-1[lg];[0:v][lg]overlay=(W-w)/2:(H-h)/2-40,` +
			`drawtext=${fontArg}text='AI MUSIC VIDEO CHANNEL':fontcolor=0xE7E9EE:fontsize=44:x=(w-text_w)/2:y=(h-text_h)/2+150,` +
			`${fadeFilter}[v]`;
		await run('ffmpeg', [...base, '-i', logo, '-filter_complex', filter, '-map', '[v]', '-map', '1:a', '-t', String(total), ...encode], {
			maxBuffer: 64 * 1024 * 1024
		});
		return;
	}
	const vf =
		`drawtext=${fontArg}text='AIMVC':fontcolor=0xE7E9EE:fontsize=150:x=(w-text_w)/2:y=(h-text_h)/2-30,` +
		`drawtext=${fontArg}text='AI MUSIC VIDEO CHANNEL':fontcolor=0x98A2B3:fontsize=36:x=(w-text_w)/2:y=(h-text_h)/2+80,` +
		fadeFilter;
	await run('ffmpeg', [...base, '-t', String(total), '-vf', vf, ...encode], { maxBuffer: 32 * 1024 * 1024 });
}

async function renderTail(outPath: string): Promise<void> {
	// A keyframe-dense 0.5 s tail so the final `-t 1800` cut lands exactly on
	// the target instead of the last keyframe before it.
	await run('ffmpeg', [
		'-y',
		'-f', 'lavfi', '-i', `color=c=black:s=${WIDTH}x${HEIGHT}:r=${FPS}`,
		'-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
		'-t', '1.0',
		'-c:v', VIDEO_ENCODER, '-g', '1', '-b:v', '1M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	], { maxBuffer: 16 * 1024 * 1024 });
}

function escapeConcat(path: string): string {
	return `file '${path.replace(/'/g, "'\\''")}'`;
}

async function renderComp(index: number, plan: CompilationFitPlan, byId: Map<string, Media>, title: string, targetSeconds: number): Promise<{ path: string; measured: number }> {
	const dir = join(OUT, `comp-${String(index).padStart(2, '0')}`);
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, 'render-plan.json'), JSON.stringify(plan, null, 2) + '\n');
	const list: string[] = [];
	let indexSeg = 0;
	const segments = plan.segments as CompilationFitSegment[];
	for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
		const segment = segments[segmentIndex];
		if (segment.kind === 'pause') continue;
		indexSeg += 1;
		const out = join(dir, `seg-${String(indexSeg).padStart(4, '0')}.ts`);
		const next = segments[segmentIndex + 1];
		const extraPause = next && next.kind === 'pause' ? next.durationSeconds : 0;
		if (segment.kind === 'generated') {
			// A 1-frame generated bumper produces an invalid TS; pad it to 0.2 s
			// and let the keyframe-dense tail + `-t 1800` trim the excess.
			await renderGenerated(Math.max(segment.durationSeconds, 0.2), out, extraPause);
		} else {
			const media = byId.get(segment.id);
			if (!media) throw new Error(`missing media ${segment.id}`);
			await normalizeVideo(media, segment.durationSeconds, out, extraPause);
		}
		list.push(escapeConcat(out));
	}
	indexSeg += 1;
	const tail = join(dir, `seg-${String(indexSeg).padStart(4, '0')}-tail.ts`);
	await renderTail(tail);
	list.push(escapeConcat(tail));
	const listPath = join(dir, 'concat.txt');
	await writeFile(listPath, list.join('\n') + '\n');
	const finalPath = join(dir, `dj-sets-comp-${String(index).padStart(2, '0')}-v2.mp4`);
	await run('ffmpeg', [
		'-y', '-f', 'concat', '-safe', '0', '-i', listPath,
		'-c', 'copy', '-t', String(targetSeconds), '-metadata', `title=${title}`, '-movflags', '+faststart', finalPath
	], { maxBuffer: 64 * 1024 * 1024 });
	const { stdout } = await run('ffprobe', [
		'-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', finalPath
	]);
	return { path: finalPath, measured: Number(stdout.trim()) };
}

async function main() {
	const args = new Set(process.argv.slice(2));
	// This seed builder writes plans and manifest even in --plan-only mode.
	// Production edits must use the Operator's saved order and programming audit.
	try {
		const catalog = JSON.parse(await readFile(join(OUT, 'catalog-v2.json'), 'utf8')) as {
			programmeMedia?: unknown;
		};
		if (catalog.programmeMedia !== undefined) {
			throw new Error(
				'production_seed_builder_refused: this output contains production station assignments. ' +
				'Use scripts/dj-sets-render-state.mts --comp comp-NN for the saved Operator order. ' +
				'For seed/proposal planning, choose a separate fresh DJ_SETS_OUT.'
			);
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
	await mkdir(PLANS, { recursive: true });
	const [collection, bumpers] = await Promise.all([probeAll(COLLECTION), probeAll(BUMPERS)]);
	const METADATA = join(REPO, '.media-studio', 'artifacts', 'showrunner-metadata.json');
	const STATE = join(OUT, 'state-v2.json');
	const metadata = existsSync(METADATA)
		? ((JSON.parse(await readFile(METADATA, 'utf8')) as { items: Record<string, any> }).items ?? {})
		: {};
	const state = existsSync(STATE) ? (JSON.parse(await readFile(STATE, 'utf8')) as { removed?: string[] }) : {};
	const removed = new Set(Array.isArray(state.removed) ? state.removed : []);
	const withMeta = collection.map((media) => {
		const md = metadata[media.path];
		return {
			...media,
			premiere: FORCED_PREMIERES.has(basename(media.path)) || Boolean(md?.premiere),
			uploadedAt: md?.uploadedAt as string | undefined,
			creatorName: md?.creatorName as string | undefined,
			showrunnerTitle: md?.title as string | undefined,
			genre: md?.genre as string | undefined,
			issues: EXCLUDED_FILES.has(basename(media.path))
				? ['excluded_by_operator']
				: Array.isArray(md?.issues)
					? (md.issues as string[])
					: ['no_showrunner_metadata'],
			matched: Boolean(md?.matched)
		};
	});
	const clips = withMeta.filter(
		(media) =>
			!/bumper/i.test(basename(media.path)) &&
			media.matched &&
			(media.issues ?? []).length === 0 &&
			!removed.has(media.path)
	);
	const flagged = withMeta.filter((media) => !clips.includes(media));
	const orderedBumpers = [...bumpers].sort((left, right) => right.mtimeMs - left.mtimeMs);
	const theBass = orderedBumpers.find((bumper) => /TheBass_Bumper/i.test(basename(bumper.path)));
	const worldPremiere = orderedBumpers.find((bumper) => /Premier_Bumper/i.test(basename(bumper.path)));
	const premiereIds = clips.filter((clip) => clip.premiere).map((clip) => clip.path);
	const threaded = orderByThreads(clips.map((clip) => ({ ...clip, name: basename(clip.path) })));
	const premiereExtraSeconds =
		(worldPremiere ? worldPremiere.durationSeconds * FORCED_PREMIERES.size : 0) +
		(theBass?.durationSeconds ?? 0) +
		15 +
		0.5;
	const { shows, skipped, leftover } = partition(threaded, FORCED_PREMIERES, premiereExtraSeconds);
	console.log(
		`cleanClips=${clips.length} flagged=${flagged.length} bumpers=${bumpers.length} shows=${shows.length} endBumper=${theBass ? basename(theBass.path) : 'none'} premiereBumper=${worldPremiere ? basename(worldPremiere.path) : 'none'} premieres=${premiereIds.length}`
	);
	for (const media of flagged) {
		console.log(`FLAGGED (${(media.issues ?? []).join(',')}): ${basename(media.path)}`);
	}
	for (const clip of skipped) {
		console.log(`SKIP (longer than the 30-min reserve, never trimmed): ${clip.durationSeconds.toFixed(1)}s ${basename(clip.path)}`);
	}
	for (const clip of leftover) {
		console.log(`LEFTOVER (under-filled bin, held for another show): ${clip.durationSeconds.toFixed(1)}s ${basename(clip.path)}`);
	}
	const byId = new Map([...collection, ...bumpers].map((media) => [media.path, media]));
	const manifest: any = {
		schema: 'aimvs-dj-sets-compilations/v2',
		collection: COLLECTION,
		bumpers: BUMPERS,
		fps: FPS,
		pauseSeconds: PAUSE_SECONDS,
		fadeSeconds: FADE_SECONDS,
		skipped: skipped.map((clip) => ({ path: clip.path, durationSeconds: clip.durationSeconds })),
		leftover: leftover.map((clip) => ({ path: clip.path, durationSeconds: clip.durationSeconds })),
		flagged: flagged.map((media) => ({
			path: media.path,
			name: basename(media.path),
			issues: media.issues ?? [],
			matched: Boolean(media.matched),
			uploadedAt: media.uploadedAt ?? null,
			premiere: Boolean(media.premiere)
		})),
		comps: [] as any[]
	};
	for (let i = 0; i < shows.length; i += 1) {
		const show = shows[i];
		const index = i + 1;
		const targetSeconds = show.minutes * 60;
		const title = show.isPremiere
			? `Premiere Night (${show.minutes} min)`
			: `Compilation ${String(index).padStart(2, '0')} (${show.minutes} min)`;
		const plan = buildPlan(index, show.clips, orderedBumpers, targetSeconds, premiereIds, worldPremiere?.path, theBass?.path);
		await writeFile(
			join(PLANS, `comp-${String(index).padStart(2, '0')}.json`),
			JSON.stringify({ ...plan, title }, null, 2) + '\n'
		);
		const clipped = plan.segments.filter((segment) => segment.kind === 'clip');
		const bumpersUsed = plan.segments.filter((segment) => segment.kind === 'bumper');
		const exact = plan.totalFrames === plan.targetFrames;
		const noTrim = clipped.every((segment) => {
			const media = byId.get(segment.id);
			return media ? segment.frameCount === framesOf(media.durationSeconds) : false;
		});
		manifest.comps.push({
			index,
			title,
			minutes: show.minutes,
			targetSeconds,
			clipCount: clipped.length,
			bumperCount: bumpersUsed.length,
			generatedSeconds: Number(plan.generatedSeconds.toFixed(3)),
			totalFrames: plan.totalFrames,
			exact,
			noTrim,
			premieres: show.clips.filter((media) => media.premiere).length,
			endBumper: theBass ? basename(theBass.path) : null,
			premiereBumper: worldPremiere ? basename(worldPremiere.path) : null,
			clips: show.clips.map((media) => ({
				name: basename(media.path),
				creator: media.creatorName ?? null,
				genre: media.genre ?? null,
				uploadedAt: media.uploadedAt ?? null,
				premiere: Boolean(media.premiere),
				durationSeconds: Number(media.durationSeconds.toFixed(2))
			})),
			segments: plan.segments.map((segment) => ({
				kind: segment.kind,
				id: segment.id,
				startFrame: segment.startFrame,
				frameCount: segment.frameCount,
				durationSeconds: Number(segment.durationSeconds.toFixed(3))
			}))
		});
		console.log(
			`comp ${index} (${show.minutes} min): clips=${clipped.length} bumpers=${bumpersUsed.length} intro=${plan.generatedSeconds.toFixed(2)}s frames=${plan.totalFrames} exact=${exact} noTrim=${noTrim}`
		);
	}
	await writeFile(join(OUT, 'manifest-v2.json'), JSON.stringify(manifest, null, 2) + '\n');
	const summaryLines = [
		'# Compilation summary — review before final render',
		'',
		`Clean reconciled videos: ${clips.length} · flagged: ${flagged.length} · premieres: ${premiereIds.length}`,
		`End bumper: ${theBass ? basename(theBass.path) : 'none'} · premiere bumper: ${worldPremiere ? basename(worldPremiere.path) : 'none'}`,
		''
	];
	for (const comp of manifest.comps) {
		summaryLines.push(`## ${comp.title}`);
		summaryLines.push(`${comp.clipCount} videos · ${comp.bumperCount} bumpers · branded intro ${comp.generatedSeconds}s · ${comp.premieres} premiere(s) · exact=${comp.exact} noTrim=${comp.noTrim}`);
		for (const clip of comp.clips) {
			summaryLines.push(`- ${clip.premiere ? '**[PREMIERE]** ' : ''}${clip.name} — ${clip.creator ?? 'unknown'} — ${clip.genre ?? 'music_video'} — uploaded ${clip.uploadedAt ?? 'unknown'}`);
		}
		summaryLines.push('');
	}
	if (flagged.length) {
		summaryLines.push('## Flagged / excluded (not in compilations)');
		for (const media of flagged) summaryLines.push(`- ${basename(media.path)} — ${(media.issues ?? []).join(', ')}`);
		summaryLines.push('');
	}
	await writeFile(join(OUT, 'compilation-summary.md'), `${summaryLines.join('\n')}\n`);
	await writeFile(
		join(OUT, 'compilation-summary.json'),
		`${JSON.stringify({ schema: 'aimvc-compilation-summary/v1', cleanClips: clips.length, flagged: flagged.length, premieres: premiereIds.length, endBumper: theBass ? basename(theBass.path) : null, premiereBumper: worldPremiere ? basename(worldPremiere.path) : null, comps: manifest.comps.map((comp: any) => ({ index: comp.index, title: comp.title, clipCount: comp.clipCount, bumperCount: comp.bumperCount, premieres: comp.premieres, generatedSeconds: comp.generatedSeconds, exact: comp.exact, noTrim: comp.noTrim, clips: comp.clips })), flaggedVideos: flagged.map((media) => ({ name: basename(media.path), issues: media.issues ?? [] })) }, null, 2)}\n`
	);
	console.log(`plans written to ${PLANS}`);

	if (args.has('--plan-only')) return;
	let renderIndex: number | null = null;
	if (!args.has('--all')) {
		const compFlag = process.argv.indexOf('--comp');
		const inline = process.argv.find((arg) => arg.startsWith('--comp='));
		if (compFlag >= 0) renderIndex = Number(process.argv[compFlag + 1]);
		else if (inline) renderIndex = Number(inline.split('=')[1]);
	}
	const targets = args.has('--all')
		? manifest.comps.map((comp: any) => comp.index)
		: renderIndex
			? [renderIndex]
			: [];
	for (const index of targets) {
		const comp = manifest.comps.find((entry: any) => entry.index === index);
		if (!comp) continue;
		const plan = JSON.parse(
			await readFile(join(PLANS, `comp-${String(index).padStart(2, '0')}.json`), 'utf8')
		) as CompilationFitPlan;
		const finalPath = join(OUT, `comp-${String(index).padStart(2, '0')}`, `dj-sets-comp-${String(index).padStart(2, '0')}-v2.mp4`);
		if (args.has('--resume') && existsSync(finalPath)) {
			console.log(`comp ${index}: exists, skip`);
			continue;
		}
		const started = Date.now();
		const result = await renderComp(index, plan, byId, comp.title, comp.targetSeconds);
		console.log(`comp ${index}: ${result.path} measured=${result.measured}s (${((Date.now() - started) / 1000).toFixed(0)}s)`);
	}
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
