<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts" generics="T extends ProductionAudioClip | ProductionVideoClip">
	import {
		productionAudioClipSchema,
		productionVideoClipSchema,
		type ProductionAudioClip,
		type ProductionVideoClip
	} from '$lib/dj-mix/production';
	import { editProductionClip, productionClipRecordingRange } from './production-clip-edit';
	interface Props {
		clip: T;
		disabled?: boolean;
		fps: number;
		recordingDuration: number;
		prerollSeconds: number;
		programDuration: number;
		timeSeconds: number;
		onChange: (clip: T) => void;
		onSeek: (seconds: number) => void;
	}
	let {
		clip,
		disabled = false,
		fps,
		recordingDuration,
		prerollSeconds,
		programDuration,
		timeSeconds,
		onChange,
		onSeek
	}: Props = $props();
	let error = $state('');
	const duration = $derived(clip.endSeconds - clip.startSeconds);
	const clockDuration = $derived(clip.clock === 'program' ? programDuration : recordingDuration);
	const playhead = $derived(timeSeconds + (clip.clock === 'program' ? prerollSeconds : 0));
	const isImage = $derived('kind' in clip && clip.kind === 'image');
	function change(next: T) {
		error = '';
		const parsed = (
			'kind' in next ? productionVideoClipSchema : productionAudioClipSchema
		).safeParse(next);
		if (!parsed.success) {
			error = parsed.error.issues[0]?.message ?? 'Check the clip settings.';
			return;
		}
		if (
			next.endSeconds <= next.startSeconds ||
			next.endSeconds > (next.clock === 'program' ? programDuration : recordingDuration) ||
			next.startSeconds < 0
		) {
			error = 'Keep a positive clip range inside its clock.';
			return;
		}
		if (next.fadeInSeconds + next.fadeOutSeconds > next.endSeconds - next.startSeconds) {
			error = 'The two fades must fit inside the clip.';
			return;
		}
		if (
			!isImage &&
			next.sourceDurationSeconds !== undefined &&
			(next.inSeconds >= next.sourceDurationSeconds ||
				(!('loop' in next && next.loop) &&
					next.inSeconds + next.endSeconds - next.startSeconds >
						next.sourceDurationSeconds + 0.001))
		) {
			error =
				'The selected range extends beyond the source. Shorten the clip or adjust its in-point.';
			return;
		}
		onChange(next);
	}
	function edit(operation: 'move' | 'trim-start' | 'trim-end', delta: number) {
		try {
			change(
				editProductionClip(clip, operation, delta, { fps, clockDurationSeconds: clockDuration })
			);
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not adjust the clip.';
		}
	}
	function value(event: Event) {
		return (event.currentTarget as HTMLInputElement).valueAsNumber;
	}
	function changeClock(clock: 'recording' | 'program') {
		if (clock === clip.clock) return;
		const delta = clock === 'program' ? prerollSeconds : -prerollSeconds;
		change({
			...clip,
			clock,
			startSeconds: clip.startSeconds + delta,
			endSeconds: clip.endSeconds + delta
		});
	}
</script>

<fieldset class="clip-timing" {disabled}>
	<div class="quick-actions" aria-label="Clip position controls">
		<button onclick={() => onSeek(productionClipRecordingRange(clip, prerollSeconds).startSeconds)}
			>Go to clip</button
		>
		<button onclick={() => edit('move', playhead - clip.startSeconds)}>Move to playhead</button>
		<button aria-label="Move clip one frame earlier" onclick={() => edit('move', -1 / fps)}
			>−1 frame</button
		>
		<button aria-label="Move clip one frame later" onclick={() => edit('move', 1 / fps)}
			>+1 frame</button
		>
	</div>
	<p class="hint">
		Moving preserves the duration and source. Trimming changes the visible range. Duration: {duration.toFixed(
			3
		)} s.
	</p>
	<div class="fields">
		<label
			>Move to (s)<input
				type="number"
				min="0"
				max={clockDuration - duration}
				step={1 / fps}
				value={clip.startSeconds}
				onchange={(event) => edit('move', value(event) - clip.startSeconds)}
			/></label
		>
		<label
			>Time reference<select
				value={clip.clock}
				onchange={(event) => changeClock(event.currentTarget.value as 'recording' | 'program')}
				><option value="recording">Recording time</option><option value="program"
					>Program time</option
				></select
			></label
		>
		<label
			>Trim start (s)<input
				type="number"
				min="0"
				max={clip.endSeconds - 1 / fps}
				step={1 / fps}
				value={clip.startSeconds}
				onchange={(event) => edit('trim-start', value(event) - clip.startSeconds)}
			/></label
		>
		<label
			>Trim end (s)<input
				type="number"
				min={clip.startSeconds + 1 / fps}
				max={clockDuration}
				step={1 / fps}
				value={clip.endSeconds}
				onchange={(event) => edit('trim-end', value(event) - clip.endSeconds)}
			/></label
		>
	</div>
	<div class="quick-actions" aria-label="Clip trim controls">
		<button
			disabled={playhead <= clip.startSeconds || playhead >= clip.endSeconds}
			onclick={() => edit('trim-start', playhead - clip.startSeconds)}
			>Trim start to playhead</button
		>
		<button
			disabled={playhead <= clip.startSeconds || playhead >= clip.endSeconds}
			onclick={() => edit('trim-end', playhead - clip.endSeconds)}>Trim end to playhead</button
		>
	</div>
	{#if !isImage}
		<label
			>Source in-point (s)<input
				type="number"
				min="0"
				step={1 / fps}
				value={clip.inSeconds}
				onchange={(event) => change({ ...clip, inSeconds: value(event) })}
			/></label
		>
		<p class="hint">
			Source length: {clip.sourceDurationSeconds?.toFixed(3) ?? 'unmeasured'} s. Change the in-point to
			use a different part without moving the clip.
		</p>
	{/if}
	<div class="fields">
		<label
			>Fade in (s)<input
				type="number"
				min="0"
				max={Math.min(30, duration - clip.fadeOutSeconds)}
				step=".01"
				value={clip.fadeInSeconds}
				onchange={(event) => change({ ...clip, fadeInSeconds: value(event) })}
			/></label
		>
		<label
			>Fade out (s)<input
				type="number"
				min="0"
				max={Math.min(30, duration - clip.fadeInSeconds)}
				step=".01"
				value={clip.fadeOutSeconds}
				onchange={(event) => change({ ...clip, fadeOutSeconds: value(event) })}
			/></label
		>
	</div>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</fieldset>

<style>
	.clip-timing {
		min-width: 0;
		border: 0;
		padding: 0;
		margin: 0;
	}
	.quick-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		margin: 0.6rem 0;
	}
	.fields {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.6rem;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		margin: 0.5rem 0;
		min-width: 0;
		font-size: var(--text-xs);
	}
	input,
	select {
		width: 100%;
		min-height: 34px;
		padding: 0.4rem;
		box-sizing: border-box;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font: inherit;
	}
	button {
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		padding: 0.45rem 0.6rem;
		background: var(--color-surface-raised);
		color: var(--color-text-secondary);
		font: inherit;
		font-size: var(--text-xs);
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	button:focus-visible,
	input:focus-visible,
	select:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 2px;
	}
	.hint,
	.error {
		font-size: var(--text-xs);
		line-height: 1.5;
		color: var(--color-text-muted);
	}
	.error {
		color: var(--color-text-primary);
		border-left: 2px solid var(--color-accent-interactive);
		padding-left: 0.6rem;
	}
</style>
