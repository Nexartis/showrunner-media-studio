/**
 * Deterministic native-ffmpeg adapter for an approved Media Studio render plan.
 *
 * This is deliberately pure: the supervised sidecar resolves/probes assets and
 * capabilities, then executes the returned argument vector without a shell.
 */
import type { FinishingOverlay, OverlayKeyframe } from '../../finishing/contracts.ts';
import type { FinishingRenderPlan } from '../../finishing/render-plan.ts';

type ResolvedFinishingOverlay = FinishingRenderPlan['overlays'][number];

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

export function escapeDrawtext(value: string): string {
	let escaped = '';
	for (const character of value) {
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

function escapeFilterPath(value: string): string {
	if (!value.trim()) throw new Error('finishing_filter_path_required');
	return value
		.replaceAll('\\', '\\\\')
		.replaceAll(':', '\\:')
		.replaceAll("'", "\\'")
		.replaceAll(',', '\\,')
		.replaceAll(';', '\\;')
		.replaceAll('[', '\\[')
		.replaceAll(']', '\\]');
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

function enabled(overlay: ResolvedFinishingOverlay): string {
	return `:enable=between(t\\,${fmt(overlay.timing.startSeconds)}\\,${fmt(overlay.endSeconds)})`;
}

function textAlpha(overlay: ResolvedFinishingOverlay): string {
	const transitions: string[] = [];
	if (overlay.timing.fadeInSeconds > 0) {
		transitions.push(
			`if(lt(t\\,${fmt(overlay.timing.startSeconds + overlay.timing.fadeInSeconds)})\\,(t-${fmt(overlay.timing.startSeconds)})/${fmt(overlay.timing.fadeInSeconds)}\\,1)`
		);
	}
	if (overlay.timing.fadeOutSeconds > 0) {
		transitions.push(
			`if(gt(t\\,${fmt(overlay.endSeconds - overlay.timing.fadeOutSeconds)})\\,(${fmt(overlay.endSeconds)}-t)/${fmt(overlay.timing.fadeOutSeconds)}\\,1)`
		);
	}
	const transition =
		transitions.length === 2 ? `min(${transitions[0]}\\,${transitions[1]})` : transitions[0];
	if (!transition) return overlay.opacity === 1 ? '' : `:alpha=${fmt(overlay.opacity)}`;
	return `:alpha='${overlay.opacity === 1 ? transition : `${fmt(overlay.opacity)}*(${transition})`}'`;
}

function textPanel(overlay: ResolvedFinishingOverlay): string {
	if (overlay.kind !== 'text') return '';
	if (overlay.stylePreset === 'black-panel') return ':box=1:boxcolor=black@0.78:boxborderw=18';
	if (overlay.stylePreset === 'lower-edge') return ':box=1:boxcolor=black@0.52:boxborderw=8';
	return '';
}

function logoFade(overlay: ResolvedFinishingOverlay): string {
	const filters: string[] = [];
	if (overlay.timing.fadeInSeconds > 0)
		filters.push(
			`fade=t=in:st=${fmt(overlay.timing.startSeconds)}:d=${fmt(overlay.timing.fadeInSeconds)}:alpha=1`
		);
	if (overlay.timing.fadeOutSeconds > 0)
		filters.push(
			`fade=t=out:st=${fmt(overlay.endSeconds - overlay.timing.fadeOutSeconds)}:d=${fmt(overlay.timing.fadeOutSeconds)}:alpha=1`
		);
	return filters.length ? `,${filters.join(',')}` : '';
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

	let logoIndex = 0;
	for (const [index, overlay] of plan.overlays.entries()) {
		const output = `layer${index}`;
		if (overlay.kind === 'logo') {
			const stream = logoIndex + 1;
			logoIndex += 1;
			const frameWidth = plan.frame.width ?? runtime.mainDimensions.width;
			const targetWidth = Math.max(1, Math.round(frameWidth * overlay.width));
			const rotation = overlay.rotationDegrees
				? `,rotate=${fmt(overlay.rotationDegrees)}*PI/180:ow=rotw(iw):oh=roth(ih):c=none`
				: '';
			stages.push(
				`[${stream}:v]loop=loop=-1:size=1:start=0,setpts=N/25/TB,scale=${targetWidth}:-2,` +
					`format=rgba${rotation},colorchannelmixer=aa=${fmt(overlay.opacity)}${logoFade(overlay)}[logo${index}]`
			);
			stages.push(
				`[${previous}][logo${index}]overlay=${position(overlay, 'x', 'W', 'w')}:` +
					`${position(overlay, 'y', 'H', 'h')}:shortest=1${enabled(overlay)}[${output}]`
			);
		} else {
			if (overlay.rotationDegrees) throw new Error('finishing_text_rotation_unsupported');
			const italicSuffix = overlay.italic ? ':italic' : '';
			const fontKey = `${overlay.fontFamily}:${overlay.fontWeight}${italicSuffix}`;
			const fontFile =
				runtime.fontFiles?.[fontKey] ??
				(overlay.italic ? undefined : runtime.fontFiles?.[overlay.fontFamily]);
			if (!fontFile) throw new Error(`finishing_font_asset_missing:${fontKey}`);
			stages.push(
				`[${previous}]drawtext=fontfile=${escapeFilterPath(fontFile)}:` +
					`text=${escapeDrawtext(overlay.content)}:fontsize=${fmt(overlay.fontSizePixels)}:` +
					`fontcolor=${normalizedColor(overlay.color)}${textPanel(overlay)}:x=${position(overlay, 'x', 'w', 'tw')}:` +
					`y=${position(overlay, 'y', 'h', 'th')}${textAlpha(overlay)}${enabled(overlay)}[${output}]`
			);
		}
		previous = output;
	}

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
	for (const input of logoInputs) args.push('-i', input.file);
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
