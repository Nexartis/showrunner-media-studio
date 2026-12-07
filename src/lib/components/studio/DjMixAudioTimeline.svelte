<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import type { DjMixProduction, ProductionAudioClip } from '$lib/dj-mix/production';
	import {
		editProductionClip,
		productionClipRecordingRange,
		type ClipEditOperation
	} from './production-clip-edit';
	import ProductionClipTiming from './ProductionClipTiming.svelte';
	let {
		production,
		recordingDuration,
		fps,
		pixelsPerSecond,
		timeSeconds,
		disabled = false,
		onEdit,
		onSeek
	}: {
		production: DjMixProduction;
		recordingDuration: number;
		fps: number;
		pixelsPerSecond: number;
		timeSeconds: number;
		disabled?: boolean;
		onEdit: (change: (value: DjMixProduction) => void) => void;
		onSeek: (seconds: number) => void;
	} = $props();
	let selected = $state('');
	let drag = $state<{
		layerId: string;
		clip: ProductionAudioClip;
		next: ProductionAudioClip;
		operation: ClipEditOperation;
		startX: number;
	} | null>(null);
	let error = $state('');
	const selection = $derived.by(() => {
		for (const layer of production.audioLayers) {
			const clip = layer.clips.find((c) => c.id === selected);
			if (clip) return { layer, clip };
		}
		return null;
	});
	const programDuration = $derived(
		recordingDuration + production.program.prerollSeconds + production.program.postrollSeconds
	);
	const label = (clip: ProductionAudioClip) => clip.filePath.split(/[\\/]/).at(-1) ?? 'Audio clip';
	const range = (clip: ProductionAudioClip) =>
		productionClipRecordingRange(clip, production.program.prerollSeconds);
	function replace(layerId: string, clip: ProductionAudioClip, expected?: ProductionAudioClip) {
		onEdit((value) => {
			const layer = value.audioLayers.find((l) => l.id === layerId);
			if (!layer) return;
			const index = layer.clips.findIndex((c) => c.id === clip.id);
			if (index >= 0) {
				if (expected && JSON.stringify(layer.clips[index]) !== JSON.stringify(expected))
					throw new Error(
						'The audio clip changed during this gesture. Select it again before editing.'
					);
				layer.clips[index] = clip;
			}
		});
	}
	function edited(clip: ProductionAudioClip, operation: ClipEditOperation, delta: number) {
		return editProductionClip(clip, operation, delta, {
			fps,
			clockDurationSeconds: clip.clock === 'program' ? programDuration : recordingDuration
		});
	}
	function startDrag(
		event: PointerEvent,
		layerId: string,
		clip: ProductionAudioClip,
		operation: ClipEditOperation
	) {
		if (disabled || event.button !== 0) return;
		event.preventDefault();
		selected = clip.id;
		error = '';
		const handle = event.currentTarget as HTMLButtonElement;
		handle.focus();
		handle.setPointerCapture(event.pointerId);
		drag = { layerId, clip, next: clip, operation, startX: event.clientX };
		const move = (e: PointerEvent) => {
			if (!drag) return;
			try {
				drag = {
					...drag,
					next: edited(
						drag.clip,
						drag.operation,
						(e.clientX - drag.startX) / Math.max(0.001, pixelsPerSecond)
					)
				};
			} catch (e) {
				error = e instanceof Error ? e.message : String(e);
			}
		};
		const finish = (e: PointerEvent) => {
			const completed = drag;
			drag = null;
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', finish);
			handle.removeEventListener('pointercancel', finish);
			if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
			if (
				e.type !== 'pointercancel' &&
				completed &&
				JSON.stringify(completed.clip) !== JSON.stringify(completed.next)
			)
				replace(completed.layerId, completed.next, completed.clip);
		};
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', finish);
		handle.addEventListener('pointercancel', finish);
	}
	function nudge(
		event: KeyboardEvent,
		layerId: string,
		clip: ProductionAudioClip,
		operation: ClipEditOperation
	) {
		if (disabled || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		selected = clip.id;
		try {
			replace(
				layerId,
				edited(
					clip,
					operation,
					(event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : 1 / fps)
				)
			);
			error = '';
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
	}
</script>

<div class="audio-selector">
	<label
		>Audio clip<select
			value={selected}
			{disabled}
			onchange={(e) => {
				selected = e.currentTarget.value;
			}}
		>
			<option value="">Select an audio clip</option>
			{#each production.audioLayers as layer (layer.id)}
				<optgroup label={layer.name}>
					{#each layer.clips as clip (clip.id)}<option value={clip.id}
							>{label(clip)} · {clip.clock}
							{clip.startSeconds.toFixed(2)}s</option
						>{/each}
				</optgroup>
			{/each}
		</select></label
	>
	<span>Preroll and postroll clips remain editable in the selected clip controls.</span>
</div>
<div class="audio-tracks" aria-label="Production audio tracks">
	{#each production.audioLayers as layer (layer.id)}
		<div
			class="audio-track"
			class:muted={!layer.enabled}
			role="group"
			aria-label={`Audio track ${layer.name}`}
		>
			<span class="track-name" title={layer.name}>{layer.name}</span>
			{#each layer.clips as original (original.id)}
				{@const clip = drag?.clip.id === original.id ? drag.next : original}
				{@const projected = range(clip)}
				<div
					class="audio-clip"
					class:selected={selected === clip.id}
					style:left={`${projected.startSeconds * pixelsPerSecond}px`}
					style:width={`${(clip.endSeconds - clip.startSeconds) * pixelsPerSecond}px`}
				>
					<button
						class="handle"
						aria-label={`Trim start of ${label(clip)}`}
						title="Trim start · Arrow keys: one frame; Shift: one second"
						{disabled}
						onpointerdown={(e) => startDrag(e, layer.id, clip, 'trim-start')}
						onkeydown={(e) => nudge(e, layer.id, clip, 'trim-start')}>│</button
					>
					<button
						class="clip-body"
						aria-label={`Select and move ${label(clip)} on ${layer.name}`}
						aria-pressed={selected === clip.id}
						title={`${label(clip)} · ${clip.clock} clock · drag to move; Arrow keys: one frame; Shift: one second`}
						{disabled}
						onpointerdown={(e) => startDrag(e, layer.id, clip, 'move')}
						onkeydown={(e) => nudge(e, layer.id, clip, 'move')}
						onclick={() => {
							selected = clip.id;
							onSeek(range(clip).startSeconds);
						}}>{label(clip)}</button
					>
					<button
						class="handle"
						aria-label={`Trim end of ${label(clip)}`}
						title="Trim end · Arrow keys: one frame; Shift: one second"
						{disabled}
						onpointerdown={(e) => startDrag(e, layer.id, clip, 'trim-end')}
						onkeydown={(e) => nudge(e, layer.id, clip, 'trim-end')}>│</button
					>
				</div>
			{/each}
		</div>
	{/each}
</div>
{#if selection}
	<div class="audio-inspector" aria-label="Selected audio clip">
		<strong>{selection.layer.name} · {label(selection.clip)}</strong>
		<p>
			Drag the clip to move; drag either edge to trim. Arrow keys move one frame; Shift moves one
			second. Each completed drag is one undo step.
		</p>
		<ProductionClipTiming
			clip={selection.clip}
			{disabled}
			{fps}
			{recordingDuration}
			prerollSeconds={production.program.prerollSeconds}
			{programDuration}
			{timeSeconds}
			onChange={(clip) => replace(selection!.layer.id, clip)}
			{onSeek}
		/>
		<label
			>Gain (dB)<input
				type="number"
				min="-60"
				max="12"
				step="0.5"
				value={selection.clip.gainDb}
				{disabled}
				onchange={(e) => {
					const gainDb = Number(e.currentTarget.value);
					if (Number.isFinite(gainDb) && gainDb >= -60 && gainDb <= 12)
						replace(selection!.layer.id, { ...selection!.clip, gainDb });
				}}
			/></label
		>
		<label
			><input
				type="checkbox"
				checked={selection.layer.enabled}
				{disabled}
				onchange={(e) => {
					const enabled = e.currentTarget.checked;
					onEdit((value) => {
						const layer = value.audioLayers.find((l) => l.id === selection!.layer.id);
						if (layer) layer.enabled = enabled;
					});
				}}
			/>Enable audio track</label
		>
	</div>
{/if}
{#if error}<p class="clip-error" role="alert">{error}</p>{/if}

<style>
	.audio-selector {
		position: sticky;
		left: 0;
		max-width: min(700px, 100vw - 4rem);
		display: flex;
		gap: 0.5rem;
		align-items: center;
		flex-wrap: wrap;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		padding: 0.3rem 0;
	}
	.audio-selector select {
		max-width: 25rem;
	}

	.audio-track {
		height: 42px;
		position: relative;
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-inset);
		overflow: hidden;
		margin: 0.3rem 0;
	}
	.track-name {
		position: absolute;
		inset: 0 auto auto 0;
		padding: 0.15rem 0.35rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
		pointer-events: none;
	}
	.audio-clip {
		position: absolute;
		height: 27px;
		top: 13px;
		display: flex;
		min-width: 10px;
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
	}
	.audio-clip.selected {
		border-color: var(--color-accent-interactive);
		outline: 1px solid var(--color-accent-interactive);
	}
	.audio-clip button {
		background: transparent;
		color: var(--color-text-secondary);
		border: 0;
		padding: 0;
		touch-action: none;
	}
	.clip-body {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--text-2xs);
		text-align: left;
		cursor: grab;
	}
	.audio-clip .handle {
		flex: 0 0 9px;
		cursor: ew-resize;
		background: var(--color-surface-overlay);
	}
	.muted {
		opacity: 0.55;
	}
	.audio-inspector {
		position: sticky;
		left: 0;
		max-width: min(700px, 100vw - 4rem);
		padding: 0.5rem;
		border: 1px solid var(--color-border-subtle);
		color: var(--color-text-secondary);
		background: var(--color-surface-card);
		font-size: var(--text-xs);
	}
	.audio-inspector p {
		color: var(--color-text-muted);
		margin: 0.35rem 0;
	}
	.audio-inspector label {
		display: inline-flex;
		gap: 0.35rem;
		align-items: center;
		margin: 0.35rem 0.6rem 0.35rem 0;
	}
	.audio-inspector input[type='number'] {
		width: 5rem;
	}
	.clip-error {
		color: var(--color-accent-signal);
	}
</style>
