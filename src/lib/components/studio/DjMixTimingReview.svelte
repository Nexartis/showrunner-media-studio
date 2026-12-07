<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { type DjMixProduction, type ProductionVideoClip } from '$lib/dj-mix/production';
	import {
		type MusicalTimingMap,
		type MusicalTimingMarker,
		snapMusicalTime
	} from '$lib/dj-mix/musical-timing';
	import {
		formatPictureReviewTime,
		pictureKeyframeOffset,
		pictureKeyframeRecordingStart,
		setPictureKeyframe
	} from './picture-keyframe-edit';

	interface Props {
		production: DjMixProduction;
		timing?: MusicalTimingMap;
		duration: number;
		fps: number;
		time: number;
		pixelsPerSecond: number;
		disabled?: boolean;
		labelFor: (clip: ProductionVideoClip) => string;
		onSeek: (seconds: number) => void;
		onEdit: (change: (value: DjMixProduction) => void) => void;
	}
	let {
		production,
		timing,
		duration,
		fps,
		time,
		pixelsPerSecond,
		disabled = false,
		labelFor,
		onSeek,
		onEdit
	}: Props = $props();
	type CueMode = 'structure' | 'picture' | 'lyrics';
	let mode = $state<CueMode>('structure');
	let pickedId = $state('');
	let pickedKeyframe = $state<number | null>(null);
	let pickedCue = $state('');
	let snapMode = $state<'beat' | 'phrase' | 'cue'>('cue');
	let error = $state('');
	let drag = $state<{ clipId: string; index: number; offset: number } | null>(null);
	const preroll = $derived(production.program.prerollSeconds);
	const clips = $derived(production.videoLayers.flatMap((layer) => layer.clips));
	const clip = $derived(clips.find((c) => c.id === pickedId) ?? clips[0]);
	const keyframe = $derived(
		pickedKeyframe === null ? null : (clip?.keyframes[pickedKeyframe] ?? null)
	);
	const clipLabels = $derived(new Map(clips.map((item) => [item.id, labelFor(item)])));
	const startOf = (item: ProductionVideoClip) => pictureKeyframeRecordingStart(item, preroll);
	const showTime = (point: number) => formatPictureReviewTime(point + preroll);
	const left = (point: number) => (duration > 0 ? (100 * point) / duration : 0);
	const pointTime = $derived(clip && keyframe ? startOf(clip) + keyframe.timeSeconds : null);
	const cuePoints = $derived.by(() => {
		if (mode === 'lyrics')
			return production.lyrics.map((line) => ({
				id: line.id,
				at: line.startSeconds,
				end: line.endSeconds,
				text: line.sourceText,
				review: line.review,
				drop: false
			}));
		if (mode === 'picture')
			return production.annotations
				.filter((note) => note.id.startsWith('picture-frame-'))
				.map((note) => ({
					id: note.id,
					at: note.startSeconds - (note.clock === 'program' ? preroll : 0),
					end: undefined,
					text: note.text,
					review: note.review,
					drop: false
				}));
		return (timing?.markers ?? []).map((marker: MusicalTimingMarker) => ({
			id: marker.id,
			at: marker.timeSeconds,
			end: undefined,
			text: marker.label,
			review: marker.review,
			drop: marker.label.startsWith('Drop')
		}));
	});
	const candidate = $derived(
		pointTime === null || !timing ? null : snapMusicalTime(timing, pointTime, snapMode, fps)
	);
	const snap = $derived(
		clip &&
			candidate &&
			candidate.timeSeconds >= startOf(clip) &&
			candidate.timeSeconds <= startOf(clip) + clip.endSeconds - clip.startSeconds
			? candidate
			: null
	);

	function selectPoint(item: ProductionVideoClip, index: number, seek = true) {
		pickedId = item.id;
		pickedKeyframe = index;
		error = '';
		if (seek) onSeek(startOf(item) + item.keyframes[index].timeSeconds);
	}
	function setCue(id: string) {
		pickedCue = id;
		const cue = cuePoints.find((item) => item.id === id);
		if (cue) onSeek(cue.at);
	}
	function cueLeadIn() {
		const cue = cuePoints.find((item) => item.id === pickedCue);
		if (cue) onSeek(cue.at - 2);
	}
	function replace(before: ProductionVideoClip, after: ProductionVideoClip) {
		onEdit((value) => {
			for (const layer of value.videoLayers) {
				const index = layer.clips.findIndex((item) => item.id === before.id);
				if (index < 0) continue;
				if (JSON.stringify(layer.clips[index]) !== JSON.stringify(before))
					throw new Error('The picture changed during this edit. Select its keyframe again.');
				layer.clips[index] = after;
				return;
			}
		});
	}
	function commit(
		item: ProductionVideoClip,
		index: number | null,
		offset: number,
		position?: { x: number; y: number }
	) {
		if (disabled) return;
		const result = setPictureKeyframe(item, index, offset, position);
		replace(item, result.clip);
		pickedId = item.id;
		pickedKeyframe = result.index;
		error = '';
		onSeek(startOf(item) + offset);
	}
	function at(point: number, add = false) {
		if (!clip || (!add && pickedKeyframe === null)) return;
		try {
			commit(clip, add ? null : pickedKeyframe, pictureKeyframeOffset(clip, point, preroll, fps));
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}
	function coordinate(axis: 'x' | 'y', value: number) {
		if (!clip || !keyframe || pickedKeyframe === null) return;
		try {
			commit(clip, pickedKeyframe, keyframe.timeSeconds, {
				x: keyframe.x,
				y: keyframe.y,
				[axis]: value
			});
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}
	function remove() {
		if (!clip || pickedKeyframe === null || disabled) return;
		replace(clip, {
			...clip,
			keyframes: clip.keyframes.filter((_, i) => i !== pickedKeyframe)
		});
		pickedKeyframe = null;
	}
	function beginDrag(event: PointerEvent, item: ProductionVideoClip, index: number) {
		if (disabled || event.button !== 0 || pixelsPerSecond <= 0) return;
		const button = event.currentTarget as HTMLButtonElement;
		const x = event.clientX;
		const original = item.keyframes[index].timeSeconds;
		selectPoint(item, index, false);
		button.focus();
		button.setPointerCapture(event.pointerId);
		function move(next: PointerEvent) {
			if (Math.abs(next.clientX - x) < 3 && !drag) return;
			const duration = item.endSeconds - item.startSeconds;
			const relative = Math.max(
				0,
				Math.min(duration, original + (next.clientX - x) / pixelsPerSecond)
			);
			const offset = pictureKeyframeOffset(item, startOf(item) + relative, preroll, fps);
			drag = { clipId: item.id, index, offset };
		}
		function finish(next: PointerEvent) {
			button.removeEventListener('pointermove', move);
			button.removeEventListener('pointerup', finish);
			button.removeEventListener('pointercancel', finish);
			button.removeEventListener('lostpointercapture', finish);
			const result = drag;
			drag = null;
			if (next.type !== 'pointerup') return;
			if (!result) {
				selectPoint(item, index);
				return;
			}
			try {
				commit(item, index, result.offset);
			} catch (cause) {
				error = cause instanceof Error ? cause.message : String(cause);
			}
		}
		button.addEventListener('pointermove', move);
		button.addEventListener('pointerup', finish);
		button.addEventListener('pointercancel', finish);
		button.addEventListener('lostpointercapture', finish);
	}
</script>

<section class="review" aria-label="Music and picture timing">
	<div class="review-toolbar">
		<strong>Music &amp; picture timing</strong>
		<label
			>Show<select bind:value={mode} onchange={() => (pickedCue = '')}>
				<option value="structure">Song structure</option>
				<option value="picture">Planned picture cues</option>
				<option value="lyrics">Lyric windows</option>
			</select></label
		>
		<label
			>Cue<select
				value={pickedCue}
				disabled={!cuePoints.length}
				onchange={(event) => setCue(event.currentTarget.value)}
			>
				<option value="">Choose a cue</option>
				{#each cuePoints as cue (cue.id)}
					<option value={cue.id}
						>{showTime(cue.at)}{cue.end === undefined ? '' : `–${showTime(cue.end)}`} · {cue.text} · {cue.review}</option
					>
				{/each}
			</select></label
		>
		<button type="button" disabled={!pickedCue} onclick={cueLeadIn}>Seek 2 s before cue</button>
	</div>
	<div class="rail cues" aria-label="Review cues aligned to the recording">
		<span class="lane-name"
			>{mode === 'lyrics' ? 'Lyrics' : mode === 'picture' ? 'Planned picture' : 'Music'}</span
		>
		{#each cuePoints as cue (cue.id)}
			{#if cue.at >= 0 && cue.at <= duration}
				{#if cue.end !== undefined && cue.end > cue.at}
					<span
						class="cue-range"
						style:left={`${left(cue.at)}%`}
						style:width={`${left(Math.min(duration, cue.end) - cue.at)}%`}
					></span>
				{/if}
				<button
					type="button"
					class="cue"
					class:confirmed={cue.review === 'confirmed'}
					class:drop={cue.drop}
					class:chosen={pickedCue === cue.id}
					style:left={`${left(cue.at)}%`}
					aria-label={`${cue.text} at ${showTime(cue.at)}. ${cue.review}.`}
					title={`${showTime(cue.at)} · ${cue.text} · ${cue.review}`}
					onclick={() => setCue(cue.id)}>{cue.drop ? '▼' : '│'}</button
				>
			{/if}
		{/each}
		{#if time >= 0 && time <= duration}<span class="cursor" style:left={`${left(time)}%`}
			></span>{/if}
	</div>
	{#if clips.length}
		<div class="rail picture" aria-label="Picture clips and position keyframes">
			<span class="lane-name">Picture</span>
			{#each clips as item (item.id)}
				{@const origin = startOf(item)}
				{@const end = origin + item.endSeconds - item.startSeconds}
				{#if end > 0 && origin < duration}
					<button
						type="button"
						class="clip-range"
						class:chosen={clip?.id === item.id}
						style:left={`${left(Math.max(0, origin))}%`}
						style:width={`${left(Math.min(duration, end) - Math.max(0, origin))}%`}
						title={`${clipLabels.get(item.id)} · ${showTime(origin)}`}
						aria-label={`Select picture clip ${clipLabels.get(item.id)} at ${showTime(origin)}`}
						onclick={() => {
							pickedId = item.id;
							pickedKeyframe = null;
							onSeek(origin);
						}}>{clipLabels.get(item.id)}</button
					>
				{/if}
				{#each item.keyframes as key, index (index)}
					{@const n =
						drag?.clipId === item.id && drag?.index === index ? drag.offset : key.timeSeconds}
					{@const point = origin + n}
					{#if point >= 0 && point <= duration}
						<button
							type="button"
							class="point"
							class:chosen={clip?.id === item.id && pickedKeyframe === index}
							style:left={`${left(point)}%`}
							aria-label={`Select position keyframe ${index + 1} for ${clipLabels.get(item.id)} at ${showTime(point)}`}
							title={`${clipLabels.get(item.id)} · ${showTime(point)} · drag or use arrow keys`}
							onpointerdown={(event) => beginDrag(event, item, index)}
							onclick={(event) => {
								if (event.detail === 0 || disabled) selectPoint(item, index);
							}}
							onkeydown={(event) => {
								if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || disabled) return;
								event.preventDefault();
								selectPoint(item, index, false);
								// Commit against this marker's clip, even when selection just changed.
								try {
									const target = point + (event.key === 'ArrowLeft' ? -1 : 1) / fps;
									commit(item, index, pictureKeyframeOffset(item, target, preroll, fps));
								} catch (cause) {
									error = cause instanceof Error ? cause.message : String(cause);
								}
							}}>◆</button
						>
					{/if}
				{/each}
			{/each}
			{#if time >= 0 && time <= duration}<span class="cursor" style:left={`${left(time)}%`}
				></span>{/if}
		</div>
		<div class="review-toolbar">
			<label
				>Picture clip<select
					value={clip?.id ?? ''}
					onchange={(event) => {
						pickedId = event.currentTarget.value;
						pickedKeyframe = null;
						error = '';
						const item = clips.find((c) => c.id === pickedId);
						if (item) onSeek(startOf(item));
					}}
				>
					{#each clips as item (item.id)}<option value={item.id}
							>{clipLabels.get(item.id)} · {showTime(startOf(item))}</option
						>{/each}
				</select></label
			>
			<label
				>Keyframe<select
					value={pickedKeyframe ?? ''}
					onchange={(event) => {
						if (clip && event.currentTarget.value !== '')
							selectPoint(clip, Number(event.currentTarget.value));
						else pickedKeyframe = null;
					}}
				>
					<option value="">Choose a keyframe</option>
					{#each clip?.keyframes ?? [] as key, index (index)}
						<option value={index}>{index + 1} · {showTime(startOf(clip!) + key.timeSeconds)}</option
						>
					{/each}
				</select></label
			>
			<button type="button" onclick={() => at(time, true)} {disabled}>Add at playhead</button>
		</div>
	{/if}
	{#if keyframe && pointTime !== null}
		<fieldset class="review-toolbar" {disabled}>
			<legend
				>Position keyframe · {showTime(pointTime)} · frame {Math.round(
					(pointTime + preroll) * fps
				)}</legend
			>
			<label
				>Program seconds<input
					type="number"
					min="0"
					step={1 / fps}
					value={Number((pointTime + preroll).toFixed(6))}
					onchange={(event) => at(event.currentTarget.valueAsNumber - preroll)}
				/></label
			>
			<label
				>X<input
					type="number"
					min="-2"
					max="3"
					step=".01"
					value={keyframe.x}
					onchange={(event) => coordinate('x', event.currentTarget.valueAsNumber)}
				/></label
			>
			<label
				>Y<input
					type="number"
					min="-2"
					max="3"
					step=".01"
					value={keyframe.y}
					onchange={(event) => coordinate('y', event.currentTarget.valueAsNumber)}
				/></label
			>
			<button type="button" onclick={() => at(pointTime! - 1 / fps)}>−1 frame</button>
			<button type="button" onclick={() => at(pointTime! + 1 / fps)}>+1 frame</button>
			<button type="button" onclick={() => at(time)}>Move to playhead</button>
			<label
				>Snap<select bind:value={snapMode}
					><option value="cue">Confirmed cue</option><option value="beat">Confirmed beat</option
					><option value="phrase">Confirmed phrase</option></select
				></label
			>
			<button type="button" disabled={!snap} onclick={() => snap && at(snap.timeSeconds)}
				>Apply snap</button
			>
			{#if snap}<span>Target {showTime(snap.timeSeconds)}</span>{/if}
			<button type="button" onclick={remove}>Remove keyframe</button>
		</fieldset>
	{/if}
	{#if error}<p class="review-toolbar error" role="alert">{error}</p>{/if}
</section>

<style>
	.review {
		margin-block: 0.4rem;
	}
	.review-toolbar {
		position: sticky;
		left: 0;
		max-width: min(880px, 100vw - 4rem);
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 0.65rem;
		align-items: center;
		margin-block: 0.3rem;
		padding: 0.35rem 0.45rem;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}
	.review-toolbar label {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}
	.review-toolbar select {
		max-width: min(15rem, 44vw);
	}
	.review-toolbar input {
		width: 5.2rem;
	}
	fieldset.review-toolbar {
		border: 1px solid var(--color-border-subtle);
	}
	.rail {
		position: relative;
		height: 2.05rem;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		overflow: hidden;
	}
	.lane-name {
		position: sticky;
		left: 0.3rem;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		pointer-events: none;
	}
	.cue,
	.point {
		position: absolute;
		top: 0.55rem;
		transform: translateX(-50%);
		padding-inline: 0.15rem;
		background: transparent;
		color: var(--color-text-muted);
		border: 0;
		z-index: 1;
	}
	.cue.confirmed {
		color: var(--color-accent-interactive);
	}
	.cue.drop {
		color: var(--color-accent-signal);
	}
	.point {
		color: var(--color-accent-interactive);
		cursor: ew-resize;
		touch-action: none;
	}
	.point.chosen,
	.cue.chosen {
		color: var(--color-text-primary);
		outline: 1px solid var(--color-accent-interactive);
		z-index: 2;
	}
	.clip-range {
		position: absolute;
		top: 0.9rem;
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-subtle);
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		min-width: 0.35rem;
		font-size: var(--text-2xs);
	}
	.clip-range.chosen {
		border-color: var(--color-accent-interactive);
	}
	.cue-range {
		position: absolute;
		top: 0.9rem;
		height: 0.7rem;
		background: var(--color-surface-overlay);
	}
	.cursor {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 1px;
		pointer-events: none;
		background: var(--color-accent-interactive);
	}
	.error {
		color: var(--color-accent-signal);
	}
</style>
