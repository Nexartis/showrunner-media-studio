// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import {
	productionProgramSeconds,
	type DjMixProduction,
	type ProductionAudioClip,
	type ProductionVideoClip
} from '../src/lib/dj-mix/production.ts';
import type { FinishingOverlay } from '../src/lib/finishing/contracts.ts';
import { escapeAssText, formatAssTime } from '../src/lib/server/quality/captions.ts';
const n = (value: number) => String(Math.round(value * 1e6) / 1e6);
const quoted = (expression: string) => `'${expression}'`;
function coordinate(clip: ProductionVideoClip, axis: 'x' | 'y', start: number) {
	let expression = n(clip.keyframes.at(-1)?.[axis] ?? clip[axis]);
	for (let i = clip.keyframes.length - 1; i > 0; i--) {
		const a = clip.keyframes[i - 1],
			b = clip.keyframes[i];
		expression = `if(lt(t,${n(start + b.timeSeconds)}),${n(a[axis])}+(${n(b[axis] - a[axis])})*(t-${n(start + a.timeSeconds)})/${n(b.timeSeconds - a.timeSeconds)},${expression})`;
	}
	if (clip.keyframes.length)
		expression = `if(lt(t,${n(start + clip.keyframes[0].timeSeconds)}),${n(clip.keyframes[0][axis])},${expression})`;
	return expression;
}
export function productionVideoGraph(
	production: DjMixProduction,
	inputs: Array<{ clip: ProductionVideoClip; inputIndex: number }>,
	base: string,
	width: number,
	height: number,
	fps: number
) {
	const filters: string[] = [];
	let outLabel = base;
	for (const [index, { clip, inputIndex }] of inputs.entries()) {
		const start = productionProgramSeconds(production, clip.startSeconds, clip.clock),
			end = productionProgramSeconds(production, clip.endSeconds, clip.clock),
			duration = end - start;
		const w = Math.max(2, Math.round((width * clip.width) / 2) * 2),
			h = Math.max(2, Math.round((height * clip.height) / 2) * 2);
		const fit =
			clip.fit === 'cover'
				? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`
				: `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black@0`;
		const fades = [
			...(clip.fadeInSeconds ? [`fade=t=in:st=0:d=${n(clip.fadeInSeconds)}:alpha=1`] : []),
			...(clip.fadeOutSeconds
				? [`fade=t=out:st=${n(duration - clip.fadeOutSeconds)}:d=${n(clip.fadeOutSeconds)}:alpha=1`]
				: [])
		];
		filters.push(
			`[${inputIndex}:v]trim=start=${n(clip.inSeconds)}:duration=${n(duration)},setpts=PTS-STARTPTS,fps=${fps},format=rgba,${fit},setsar=1,colorchannelmixer=aa=${n(clip.opacity)}${fades.map((f) => `,${f}`).join('')},setpts=PTS+${n(start)}/TB[pv${index}]`
		);
		const next = `pvo${index}`;
		filters.push(
			`[${outLabel}][pv${index}]overlay=x=${quoted(`(${coordinate(clip, 'x', start)})*W-w/2`)}:y=${quoted(`(${coordinate(clip, 'y', start)})*H-h/2`)}:eof_action=pass:repeatlast=0:enable='gte(t,${n(start)})*lt(t,${n(end)})'[${next}]`
		);
		outLabel = next;
	}
	return { filters, outLabel };
}
export function productionAudioGraph(
	production: DjMixProduction,
	inputs: Array<{ clip: ProductionAudioClip; inputIndex: number }>,
	base: string,
	duration: number
) {
	const filters: string[] = [];
	const pre = production.program.prerollSeconds;
	const ducks = inputs
		.filter(({ clip }) => clip.duckRecordingDb < 0)
		.map(({ clip }) => {
			const start = productionProgramSeconds(production, clip.startSeconds, clip.clock),
				end = productionProgramSeconds(production, clip.endSeconds, clip.clock),
				attack = clip.duckAttackSeconds,
				release = clip.duckReleaseSeconds;
			return `if(lt(t,${n(start - attack)}),0,if(lt(t,${n(start)}),${n(clip.duckRecordingDb)}*(t-${n(start - attack)})/${n(attack || 1)},if(lt(t,${n(end)}),${n(clip.duckRecordingDb)},if(lt(t,${n(end + release)}),${n(clip.duckRecordingDb)}*(${n(end + release)}-t)/${n(release || 1)},0))))`;
		});
	const duck = ducks.reduce((a, b) => `min(${a},${b})`, '0');
	filters.push(
		`[${base}]adelay=${Math.round(pre * 48000)}S:all=1,apad,atrim=duration=${n(duration)}${ducks.length ? `,volume='pow(10,(${duck})/20)':eval=frame` : ''}[paoriginal]`
	);
	const labels = ['paoriginal'];
	for (const [index, { clip, inputIndex }] of inputs.entries()) {
		const start = productionProgramSeconds(production, clip.startSeconds, clip.clock),
			length = clip.endSeconds - clip.startSeconds;
		const fade = [
			...(clip.fadeInSeconds ? [`afade=t=in:st=0:d=${n(clip.fadeInSeconds)}`] : []),
			...(clip.fadeOutSeconds
				? [`afade=t=out:st=${n(length - clip.fadeOutSeconds)}:d=${n(clip.fadeOutSeconds)}`]
				: [])
		];
		const label = `pa${index}`;
		labels.push(label);
		filters.push(
			`[${inputIndex}:a]atrim=start=${n(clip.inSeconds)}:duration=${n(length)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${n(clip.gainDb)}dB${fade.map((f) => `,${f}`).join('')},adelay=${Math.round(start * 48000)}S:all=1,apad,atrim=duration=${n(duration)}[${label}]`
		);
	}
	filters.push(
		labels.length === 1
			? '[paoriginal]anull[paout]'
			: `${labels.map((l) => `[${l}]`).join('')}amix=inputs=${labels.length}:normalize=0:dropout_transition=0[paout]`
	);
	return { filters, outLabel: 'paout' };
}
export function productionTextOverlays(production: DjMixProduction): FinishingOverlay[] {
	return production.textOverlays.map((clip) => {
		const start = productionProgramSeconds(production, clip.startSeconds, clip.clock);
		return {
			id: clip.id,
			kind: 'text',
			content: clip.text,
			fontFamily: 'Inter',
			fontWeight: 700,
			fontSizePixels: clip.fontSize,
			color: clip.color,
			align: 'center',
			anchor: 'center',
			margin: 0,
			opacity: clip.opacity,
			x: clip.x,
			y: clip.y,
			keyframes: clip.keyframes.map((frame) => ({
				...frame,
				timeSeconds: start + frame.timeSeconds
			})),
			timing: {
				startSeconds: start,
				endSeconds: productionProgramSeconds(production, clip.endSeconds, clip.clock),
				fadeInSeconds: clip.fadeInSeconds,
				fadeOutSeconds: clip.fadeOutSeconds
			}
		};
	});
}
/** Confirmation is joint approval of audible line timing AND authored translation. */
export function productionCaptionsAss(production: DjMixProduction, width: number, height: number) {
	if (production.lyricsEnabled && production.lyrics.some((line) => line.review !== 'confirmed'))
		throw new Error('dj_mix_production_lyrics_review_required');
	const size = Math.max(12, Math.round((height * 48) / 1080));
	const header = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 0\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Bilingual,Inter,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,1,2,${Math.round(width * 0.05)},${Math.round(width * 0.05)},${Math.round(height * 0.12)},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
	return (
		header +
		(production.lyricsEnabled ? production.lyrics : [])
			.map(
				(line) =>
					`Dialogue: 0,${formatAssTime(productionProgramSeconds(production, line.startSeconds) * 1000)},${formatAssTime(productionProgramSeconds(production, line.endSeconds) * 1000)},Bilingual,,0,0,0,,${escapeAssText(line.sourceText)}\\N${escapeAssText(line.translatedText)}`
			)
			.join('\n') +
		'\n'
	);
}
