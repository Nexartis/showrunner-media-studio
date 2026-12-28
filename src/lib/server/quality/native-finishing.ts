// SPDX-License-Identifier: MIT
/**
 * Deterministic native-ffmpeg adapter for an approved Media Studio render plan.
 *
 * This is deliberately pure: the supervised sidecar resolves/probes assets and
 * capabilities, then executes the returned argument vector without a shell.
 */
import type { BarOverlay, FinishingOverlay, OverlayKeyframe } from '../../finishing/contracts.ts';
import type { FinishingRenderPlan } from '../../finishing/render-plan.ts';

type StagedOverlay = FinishingOverlay & { endSeconds?: number };

export interface OverlayStageRuntime {
	logoFiles?: Record<string, string>;
	fontFiles?: Record<string, string>;
	textFiles?: Record<string, string>;
	frameWidth?: number;
}

export interface CompiledOverlayStages {
	filters: string[];
	outLabel: string;
}

export interface LoudnessMeasurement {
	input_i: number;
	input_tp: number;
	input_lra: number;
	input_thresh: number;
	target_offset: number;
}

export interface NativeFinishingRuntime {
	inputFile: string;
	outputFile: string;
	mainDimensions: { width: number; height: number };
	logoFiles?: Readonly<Record<string, string>>;
	fontFiles?: Readonly<Record<string, string>>;
	textFiles?: Readonly<Record<string, string>>;
	hardwareH264Available?: boolean;
	loudness?: LoudnessMeasurement;
	captionsAssFile?: string;
	captionsFontsDirectory?: string;
}

export interface NativeFinishingCommand {
	args: string[];
	filterComplex: string | null;
	logoInputs: Array<{ assetId: string; file: string }>;
}

function fmt(value: number): string {
	return String(Math.round(value * 1e6) / 1e6);
}

function stripUnsafeControlChars(value: string): string {
	const normalized = value.replace(/\r\n?/g, '\n');
	let out = '';
	for (let i = 0; i < normalized.length; i += 1) {
		const code = normalized.charCodeAt(i);
		if (code === 10 || (code >= 32 && code !== 127)) {
			out += normalized[i];
		}
	}
	return out;
}

export function escapeDrawtext(value: string): string {
	const cleaned = stripUnsafeControlChars(value);
	let escaped = '';
	for (const character of cleaned) {
		if (character === '\\') escaped += '\\\\\\\\';
		else if (character === "'") escaped += "\\\\\\'";
		else if (character === ':') escaped += '\\\\:';
		else if (character === ',') escaped += '\\,';
		else if (character === ';') escaped += '\\;';
		else if (character === '[') escaped += '\\[';
		else if (character === ']') escaped += '\\]';
		else if (character === '%') escaped += '%%';
		else escaped += character;
	}
	return escaped;
}

export function escapeFilterPath(value: string): string {
	if (!value.trim()) throw new Error('finishing_filter_path_required');
	const sanitized = stripUnsafeControlChars(value).replaceAll('\n', '');
	let escaped = '';
	for (const character of sanitized) {
		if (character === '\\') escaped += '\\\\\\\\';
		else if (character === "'") escaped += "\\\\\\'";
		else if (character === ':') escaped += '\\\\:';
		else if (character === ',') escaped += '\\,';
		else if (character === ';') escaped += '\\;';
		else if (character === '[') escaped += '\\[';
		else if (character === ']') escaped += '\\]';
		else escaped += character;
	}
	return escaped;
}

// Keep each still in the graph so FFmpeg can reopen it when the main
// stream changes metadata or dimensions. Disable image sequence expansion.
export function logoStillSource(file: string): string {
	if (file !== stripUnsafeControlChars(file) || file.includes('\n'))
		throw new Error('finishing_logo_path_invalid');
	return `movie=filename=${escapeFilterPath(file)}:format_name=image2:format_opts=pattern_type=none:dec_threads=1`;
}

function normalizedColor(value: string): string {
	const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/u.exec(
		value.trim()
	);
	if (!match) throw new Error(`finishing_text_color_unsupported:${value}`);
	let digits = match[1];
	if (digits.length === 3 || digits.length === 4)
		digits = [...digits].map((digit) => `${digit}${digit}`).join('');
	return `0x${digits.toLowerCase()}`;
}

function keyframeExpression(
	frames: readonly OverlayKeyframe[],
	axis: 'x' | 'y'
): string | undefined {
	const sorted = [...frames].sort((left, right) => left.timeSeconds - right.timeSeconds);
	if (sorted.length === 0) return undefined;
	let expression = fmt(sorted.at(-1)![axis]);
	for (let index = sorted.length - 1; index > 0; index -= 1) {
		const previous = sorted[index - 1];
		const next = sorted[index];
		const span = next.timeSeconds - previous.timeSeconds;
		if (span <= 0) throw new Error('finishing_keyframe_times_not_strict');
		const interpolation =
			`${fmt(previous[axis])}+(${fmt(next[axis])}-${fmt(previous[axis])})*` +
			`(t-${fmt(previous.timeSeconds)})/${fmt(span)}`;
		expression = `if(lt(t\\,${fmt(next.timeSeconds)})\\,${interpolation}\\,${expression})`;
	}
	const first = sorted[0];
	return `if(lt(t\\,${fmt(first.timeSeconds)})\\,${fmt(first[axis])}\\,${expression})`;
}

function position(
	overlay: FinishingOverlay,
	axis: 'x' | 'y',
	frame: 'W' | 'H' | 'w' | 'h',
	item: 'w' | 'h' | 'tw' | 'th'
): string {
	const keyed = keyframeExpression(overlay.keyframes ?? [], axis);
	const explicit = overlay[axis];
	if (keyed || explicit !== undefined) return `(${keyed ?? fmt(explicit!)})*${frame}-${item}/2`;
	const margin = `${fmt(overlay.margin)}*min(${frame === 'W' ? 'W\\,H' : 'w\\,h'})`;
	if (axis === 'x') {
		if (overlay.anchor.includes('left')) return margin;
		if (overlay.anchor.includes('right')) return `${frame}-${item}-${margin}`;
	} else {
		if (overlay.anchor.includes('top')) return margin;
		if (overlay.anchor.includes('bottom')) return `${frame}-${item}-${margin}`;
	}
	return `(${frame}-${item})/2`;
}

function enabled(overlay: StagedOverlay): string {
	return `:enable=between(t\\,${fmt(overlay.timing.startSeconds)}\\,${fmt(overlayEndSeconds(overlay))})`;
}

function overlayEndSeconds(overlay: StagedOverlay): number {
	const end = overlay.endSeconds ?? overlay.timing.endSeconds;
	if (end === undefined) throw new Error('finishing_overlay_end_required');
	return end;
}

function textAlpha(overlay: StagedOverlay): string {
	const endSeconds = overlayEndSeconds(overlay);
	const transitions: string[] = [];
	if (overlay.timing.fadeInSeconds > 0) {
		transitions.push(
			`if(lt(t\\,${fmt(overlay.timing.startSeconds + overlay.timing.fadeInSeconds)})\\,(t-${fmt(overlay.timing.startSeconds)})/${fmt(overlay.timing.fadeInSeconds)}\\,1)`
		);
	}
	if (overlay.timing.fadeOutSeconds > 0) {
		transitions.push(
			`if(gt(t\\,${fmt(endSeconds - overlay.timing.fadeOutSeconds)})\\,(${fmt(endSeconds)}-t)/${fmt(overlay.timing.fadeOutSeconds)}\\,1)`
		);
	}
	const transition =
		transitions.length === 2 ? `min(${transitions[0]}\\,${transitions[1]})` : transitions[0];
	if (!transition) return overlay.opacity === 1 ? '' : `:alpha=${fmt(overlay.opacity)}`;
	return `:alpha='${overlay.opacity === 1 ? transition : `${fmt(overlay.opacity)}*(${transition})`}'`;
}

function textPanel(overlay: StagedOverlay): string {
	if (overlay.kind !== 'text') return '';
	if (overlay.stylePreset === 'black-panel') return ':box=1:boxcolor=black@0.78:boxborderw=18';
	if (overlay.stylePreset === 'lower-edge') return ':box=1:boxcolor=black@0.52:boxborderw=8';
	return '';
}

function logoFade(overlay: StagedOverlay): string {
	const endSeconds = overlayEndSeconds(overlay);
	const filters: string[] = [];
	if (overlay.timing.fadeInSeconds > 0)
		filters.push(
			`fade=t=in:st=${fmt(overlay.timing.startSeconds)}:d=${fmt(overlay.timing.fadeInSeconds)}:alpha=1`
		);
	if (overlay.timing.fadeOutSeconds > 0)
		filters.push(
			`fade=t=out:st=${fmt(endSeconds - overlay.timing.fadeOutSeconds)}:d=${fmt(overlay.timing.fadeOutSeconds)}:alpha=1`
		);
	return filters.length ? `,${filters.join(',')}` : '';
}

function barPosition(
	overlay: BarOverlay,
	axis: 'x' | 'y',
	frame: 'iw' | 'ih',
	size: 'w' | 'h'
): string {
	const explicit = overlay[axis];
	if (explicit !== undefined) return `${fmt(explicit)}*${frame}`;
	const margin = `${fmt(overlay.margin)}*${frame}`;
	if (axis === 'x') {
		if (overlay.anchor.includes('left')) return margin;
		if (overlay.anchor.includes('right')) return `${frame}-${size}-${margin}`;
	} else {
		if (overlay.anchor.includes('top')) return margin;
		if (overlay.anchor.includes('bottom')) return `${frame}-${size}-${margin}`;
	}
	return `(${frame}-${size})/2`;
}

function barStage(overlay: BarOverlay, previous: string, output: string): string {
	const endSeconds = overlayEndSeconds(overlay);
	return (
		`[${previous}]drawbox=x=${barPosition(overlay, 'x', 'iw', 'w')}:` +
		`y=${barPosition(overlay, 'y', 'ih', 'h')}:w=${fmt(overlay.width)}:h=${fmt(overlay.height)}:` +
		`color=${normalizedColor(overlay.color)}@${fmt(overlay.opacity)}:t=fill:` +
		`enable='between(t,${fmt(overlay.timing.startSeconds)},${fmt(endSeconds)})'[${output}]`
	);
}

export function compileOverlayStages(
	overlays: readonly FinishingOverlay[],
	runtime: OverlayStageRuntime,
	inputLabel: string
): CompiledOverlayStages {
	if (!inputLabel.trim()) throw new Error('finishing_overlay_input_label_required');
	const filters: string[] = [];
	let previous = inputLabel;
	let logoIndex = 0;
	for (const [index, overlay] of overlays.entries()) {
		const output = `layer${index}`;
		if (overlay.kind === 'logo') {
			// Standalone stage callers may still supply pre-bound input labels.
			const file = runtime.logoFiles?.[overlay.assetId];
			const source = file ? `${logoStillSource(file)},` : `[${++logoIndex}:v]`;
			if (runtime.frameWidth === undefined) throw new Error('finishing_logo_frame_width_required');
			const targetWidth = Math.max(1, Math.round(runtime.frameWidth * overlay.width));
			const rotation = overlay.rotationDegrees
				? `,rotate=${fmt(overlay.rotationDegrees)}*PI/180:ow=rotw(iw):oh=roth(ih):c=none`
				: '';
			filters.push(
				`${source}loop=loop=-1:size=1:start=0,setpts=N/25/TB,scale=${targetWidth}:-2,` +
					`format=rgba${rotation},colorchannelmixer=aa=${fmt(overlay.opacity)}${logoFade(overlay)}[logo${index}]`
			);
			filters.push(
				`[${previous}][logo${index}]overlay=${position(overlay, 'x', 'W', 'w')}:` +
					`${position(overlay, 'y', 'H', 'h')}:shortest=1${enabled(overlay)}[${output}]`
			);
		} else if (overlay.kind === 'bar') {
			filters.push(barStage(overlay, previous, output));
		} else {
			if (overlay.rotationDegrees) throw new Error('finishing_text_rotation_unsupported');
			const italicSuffix = overlay.italic ? ':italic' : '';
			const fontKey = `${overlay.fontFamily}:${overlay.fontWeight}${italicSuffix}`;
			const fontFile =
				runtime.fontFiles?.[fontKey] ??
				(overlay.italic ? undefined : runtime.fontFiles?.[overlay.fontFamily]);
			if (!fontFile) throw new Error(`finishing_font_asset_missing:${fontKey}`);
			const textFile = runtime.textFiles?.[overlay.id];
			const textArg = textFile
				? `textfile=${escapeFilterPath(textFile)}`
				: `text=${escapeDrawtext(overlay.content)}`;
			filters.push(
				`[${previous}]drawtext=fontfile=${escapeFilterPath(fontFile)}:expansion=none:` +
					`${textArg}:fontsize=${fmt(overlay.fontSizePixels)}:` +
					`fontcolor=${normalizedColor(overlay.color)}${textPanel(overlay)}:x=${position(overlay, 'x', 'w', 'tw')}:` +
					`y=${position(overlay, 'y', 'h', 'th')}${textAlpha(overlay)}${enabled(overlay)}[${output}]`
			);
		}
		previous = output;
	}
	return { filters, outLabel: previous };
}

function assertDimensions(value: { width: number; height: number }): void {
	if (
		!Number.isSafeInteger(value.width) ||
		!Number.isSafeInteger(value.height) ||
		value.width <= 0 ||
		value.height <= 0
	)
		throw new Error('finishing_main_dimensions_invalid');
}

export function compileNativeFinishingCommand(
	plan: FinishingRenderPlan,
	runtime: NativeFinishingRuntime
): NativeFinishingCommand {
	if (plan.schema !== 'aimvs-media-render-plan/v1')
		throw new Error('finishing_render_plan_unsupported');
	assertDimensions(runtime.mainDimensions);
	if (!runtime.inputFile.trim() || !runtime.outputFile.trim())
		throw new Error('finishing_io_path_required');
	if (plan.encoder === 'mac-hardware-h264' && runtime.hardwareH264Available !== true)
		throw new Error('finishing_hardware_encoder_unavailable');
	if (plan.audio.normalize && !runtime.loudness)
		throw new Error('finishing_loudness_probe_required');
	if (plan.captions.enabled && !runtime.captionsAssFile)
		throw new Error('finishing_captions_artifact_required');

	const logoInputs = plan.overlays
		.filter((overlay) => overlay.kind === 'logo')
		.map((overlay) => {
			const file = runtime.logoFiles?.[overlay.assetId];
			if (!file) throw new Error(`finishing_logo_asset_missing:${overlay.assetId}`);
			return { assetId: overlay.assetId, file };
		});
	const stages: string[] = [];
	let previous = '0:v';
	const adjustments = [
		`eq=brightness=${fmt(plan.video.brightness)}:contrast=${fmt(plan.video.contrast)}:saturation=${fmt(plan.video.saturation)}`,
		...(plan.video.grayscale ? ['hue=s=0'] : []),
		...(plan.video.blur > 0 ? [`gblur=sigma=${fmt(plan.video.blur)}`] : [])
	];
	stages.push(`[${previous}]${adjustments.join(',')}[adjusted]`);
	previous = 'adjusted';

	if (plan.frame.width && plan.frame.height) {
		const { width, height } = plan.frame;
		if (plan.frame.fit === 'pad') {
			stages.push(
				`[${previous}]scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
					`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[framed]`
			);
		} else {
			stages.push(
				`[${previous}]split=2[framebg][framefg];` +
					`[framebg]scale=${width}:${height}:force_original_aspect_ratio=increase,` +
					`crop=${width}:${height},boxblur=25[frameblur];` +
					`[framefg]scale=${width}:${height}:force_original_aspect_ratio=decrease[framescaled];` +
					`[frameblur][framescaled]overlay=(W-w)/2:(H-h)/2,setsar=1[framed]`
			);
		}
		previous = 'framed';
	}

	const overlayStages = compileOverlayStages(
		plan.overlays,
		{
			logoFiles: runtime.logoFiles,
			fontFiles: runtime.fontFiles,
			textFiles: runtime.textFiles,
			frameWidth: plan.frame.width ?? runtime.mainDimensions.width
		},
		previous
	);
	stages.push(...overlayStages.filters);
	previous = overlayStages.outLabel;

	if (plan.captions.enabled) {
		const fontDirectory = runtime.captionsFontsDirectory
			? `:fontsdir=${escapeFilterPath(runtime.captionsFontsDirectory)}`
			: '';
		stages.push(
			`[${previous}]ass=filename=${escapeFilterPath(runtime.captionsAssFile!)}${fontDirectory}[captions]`
		);
		previous = 'captions';
	}
	stages.push(`[${previous}]format=yuv420p[vout]`);

	const filterComplex = stages.join(';');
	const args = [
		'-nostdin',
		'-hide_banner',
		'-loglevel',
		'error',
		'-progress',
		'pipe:1',
		'-nostats',
		'-i',
		runtime.inputFile
	];
	args.push('-filter_complex', filterComplex, '-map', '[vout]', '-map', '0:a?');
	args.push('-c:v', plan.encoder === 'mac-hardware-h264' ? 'h264_videotoolbox' : 'libx264');
	if (plan.encoder === 'software-h264') args.push('-preset', 'slow', '-crf', '17');
	else args.push('-q:v', '60');
	args.push('-pix_fmt', 'yuv420p', '-r', '24', '-c:a', 'aac', '-b:a', '320k');
	if (plan.audio.normalize) {
		const measured = runtime.loudness!;
		const measurement = (value: number) => String(Math.round(value * 100) / 100);
		args.push(
			'-af',
			`loudnorm=I=-24:TP=-2:LRA=7:measured_I=${measurement(measured.input_i)}:` +
				`measured_TP=${measurement(measured.input_tp)}:measured_LRA=${measurement(measured.input_lra)}:` +
				`measured_thresh=${measurement(measured.input_thresh)}:offset=${measurement(measured.target_offset)}:linear=true`
		);
	}
	if (plan.metadata.title) args.push('-metadata', `title=${plan.metadata.title}`);
	if (plan.metadata.comment) args.push('-metadata', `comment=${plan.metadata.comment}`);
	args.push(
		'-t',
		fmt(plan.durationSeconds),
		'-shortest',
		'-movflags',
		'+faststart',
		'-y',
		runtime.outputFile
	);
	return { args, filterComplex, logoInputs };
}
