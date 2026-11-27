<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import StudioIcon from '$lib/components/ui/StudioIcon.svelte';
	import { compilationTimeline } from '$lib/compilation/timeline';

	type ActiveLayer = 'V4' | 'V3' | 'V2' | 'V1' | 'A2';

	interface TrackClip {
		id: string;
		title: string;
		artist: string;
		durationSeconds: number;
		color: string;
		transitionToNext?: { type: string; durationSeconds: number };
	}

	interface Props {
		clips: TrackClip[];
		selectedClipId: string;
		onSelectLayer: (layer: ActiveLayer) => void;
		loadedDraft: boolean;
		totalDuration: number;
		stationBugPosition: 'top-right' | 'top-left';
		audioTracksCount: number;
		onJumpToClip: (index: number) => void;
		onMoveClip: (index: number, direction: 'left' | 'right') => void;
		onCycleTransition: (index: number) => void;
	}

	let {
		clips,
		selectedClipId = $bindable(),
		onSelectLayer,
		loadedDraft,
		totalDuration,
		stationBugPosition,
		audioTracksCount,
		onJumpToClip,
		onMoveClip,
		onCycleTransition
	}: Props = $props();
	const timeline = $derived(compilationTimeline(clips));
</script>

<div class="timeline-tracks">
	<!-- Track V4: Bug -->
	<div class="track-row">
		<div class="track-header">
			<span class="track-label">V4</span>
			<span class="track-name">Station Bug</span>
		</div>
		<div class="track-lane">
			<div class="track-block bug-block" style="width: 100%;">
				<span
					>{loadedDraft
						? 'Source branding preserved — no additional logo or labels. Originals remain finishing-held.'
						: `Coral logo bug (${stationBugPosition})`}</span
				>
			</div>
		</div>
	</div>

	<!-- Track V3: Typography -->
	<div class="track-row">
		<div class="track-header">
			<span class="track-label">V3</span>
			<span class="track-name"
				>{loadedDraft ? 'Credit review candidates' : 'Zero-Chrome Titles'}</span
			>
		</div>
		<div class="track-lane sequence-lane">
			{#each timeline.segments as { clip, start, cut } (clip.id)}
				<button
					type="button"
					class="track-block title-block timeline-clip"
					class:selected={selectedClipId === clip.id}
					style="left: {totalDuration > 0
						? (start / totalDuration) * 100
						: 0}%; width: {totalDuration > 0 ? ((cut - start) / totalDuration) * 100 : 0}%;"
					onclick={() => {
						selectedClipId = clip.id;
						onSelectLayer('V3');
					}}
				>
					<span class="block-title">{clip.title}</span>
					<span class="block-sub">{clip.artist}</span>
				</button>
			{/each}
		</div>
	</div>

	<!-- Track V1: Master Video Sequence with Reorder Controls & Transition Badges -->
	<div class="track-row video-master-track">
		<div class="track-header">
			<span class="track-label">V1</span>
			<span class="track-name">Video sequence · reorder</span>
		</div>
		<div class="track-lane sequence-lane">
			{#each timeline.segments as { clip, index: i, start, cut } (clip.id)}
				<div
					class="track-block video-block timeline-clip"
					class:selected={selectedClipId === clip.id}
					style="left: {totalDuration > 0
						? (start / totalDuration) * 100
						: 0}%; width: {totalDuration > 0
						? ((cut - start) / totalDuration) * 100
						: 0}%; background-color: {clip.color};"
				>
					<button type="button" class="video-block-inner" onclick={() => onJumpToClip(i)}>
						<span class="clip-num">{String(i + 1).padStart(2, '0')}</span>
						<span class="block-title">{clip.title}</span>
						<span class="block-dur">{clip.durationSeconds}s</span>
					</button>

					<!-- Tactical Clip Reorder Controls -->
					<div class="clip-reorder-btns">
						{#if i > 0}
							<button
								type="button"
								class="reorder-btn"
								title="Move clip left in compilation"
								aria-label={`Move ${clip.title} earlier`}
								onclick={(e) => {
									e.stopPropagation();
									onMoveClip(i, 'left');
								}}
							>
								<StudioIcon name="back" size={12} />
							</button>
						{/if}
						{#if i < clips.length - 1}
							<button
								type="button"
								class="reorder-btn"
								title="Move clip right in compilation"
								aria-label={`Move ${clip.title} later`}
								onclick={(e) => {
									e.stopPropagation();
									onMoveClip(i, 'right');
								}}
							>
								<StudioIcon name="forward" size={12} />
							</button>
						{/if}
					</div>
				</div>

				<!-- Interactive Transition Badge at Cut Boundary -->
				{#if i < clips.length - 1 && clip.transitionToNext}
					<button
						type="button"
						class="transition-indicator"
						style="left: {totalDuration > 0 ? (cut / totalDuration) * 100 : 0}%;"
						aria-label={`Change transition after ${clip.title}: ${clip.transitionToNext.type}`}
						title="Click to cycle transition: {clip.transitionToNext.type} ({clip.transitionToNext
							.durationSeconds}s)"
						onclick={(e) => {
							e.stopPropagation();
							onCycleTransition(i);
						}}
					>
						{clip.transitionToNext.type.slice(0, 5)}
					</button>
				{/if}
			{/each}
		</div>
	</div>

	<!-- Track A1: Master Audio Mix -->
	<div class="track-row">
		<div class="track-header">
			<span class="track-label">A1</span>
			<span class="track-name">Master Audio Mix · Waveform preview</span>
		</div>
		<div class="track-lane audio-lane">
			{#if loadedDraft}<span
					>Original source audio preserved. No waveform analysis or additional audio claimed.</span
				>{:else}
				<div
					class="waveform-simulation"
					role="img"
					aria-label="Synthetic waveform preview; the audio mix has not been analyzed"
					style="width: 100%;"
				>
					{#each Array.from({ length: 80 }, (_, idx) => idx) as idx (idx)}
						<span class="wave-bar" style="height: {25 + ((idx * 19) % 55)}%;"></span>
					{/each}
				</div>
			{/if}
		</div>
	</div>

	<!-- Track A2: Voiceover / Ducking -->
	<div class="track-row">
		<div class="track-header">
			<span class="track-label">A2</span>
			<span class="track-name">DJ Voiceover & Auto-Ducking</span>
		</div>
		<div class="track-lane audio-lane">
			{#if loadedDraft}<span
					>{audioTracksCount} additional audio tracks. No placeholder announcer or station bumper.</span
				>{:else}
				<div class="track-block voice-block" style="left: 2%; width: 22%;">
					<span>🎤 DJ announcer intro (ducking on/off only)</span>
				</div>
				<div class="track-block voice-block" style="left: 48%; width: 18%;">
					<span>🎤 Station ID Bumper</span>
				</div>
			{/if}
		</div>
	</div>
</div>

<style>
	.timeline-tracks {
		flex: 1;
		display: flex;
		flex-direction: column;
		overflow-y: auto;
	}

	.track-row {
		display: flex;
		height: 44px;
		border-bottom: 1px solid var(--color-surface-raised);
	}

	.video-master-track {
		height: 54px;
		background: var(--color-surface-inset);
	}

	.track-header {
		width: var(--compilation-track-header-width, 170px);
		background: var(--color-surface-card);
		border-right: 1px solid var(--color-surface-overlay);
		display: flex;
		align-items: center;
		padding: 0 10px;
		gap: 8px;
		flex-shrink: 0;
	}

	.track-label {
		font-family: var(--font-mono);
		font-size: 0.7rem;
		font-weight: 700;
		background: var(--color-surface-overlay);
		color: var(--color-accent-interactive);
		padding: 2px 6px;
		border-radius: 4px;
	}

	.track-name {
		font-size: 0.72rem;
		color: var(--color-text-secondary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.track-lane {
		flex: 1;
		position: relative;
		display: flex;
		align-items: center;
		padding: 4px;
		overflow: hidden;
	}

	.sequence-lane {
		padding-inline: 0;
	}

	.track-block.timeline-clip {
		position: absolute;
		top: 4px;
		height: calc(100% - 8px);
	}

	.track-block {
		height: 85%;
		border-radius: 4px;
		border: 1px solid var(--color-border-strong);
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 8px;
		font-size: 0.72rem;
		color: var(--color-text-primary);
		cursor: pointer;
		position: relative;
		overflow: hidden;
		transition:
			border-color 0.15s,
			box-shadow 0.15s;
	}

	.track-block.selected {
		border-color: var(--color-accent-interactive);
		box-shadow: 0 0 10px rgba(56, 189, 248, 0.4);
	}

	.bug-block {
		background: var(--color-surface-overlay);
		border-color: var(--color-text-faint);
	}

	.title-block {
		background: var(--color-surface-raised);
	}

	.video-block {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 4px;
	}

	.video-block-inner {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 6px;
		height: 100%;
		cursor: pointer;
		overflow: hidden;
	}

	.clip-num {
		font-family: var(--font-mono);
		font-weight: 700;
		color: var(--color-accent-interactive);
		font-size: 0.75rem;
	}

	.block-title {
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.block-sub {
		font-size: 0.65rem;
		color: var(--color-text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.block-dur {
		font-family: var(--font-mono);
		font-size: 0.65rem;
		color: var(--color-text-muted);
	}

	.clip-reorder-btns {
		display: flex;
		gap: 2px;
		margin-left: 4px;
	}

	.reorder-btn {
		background: rgba(0, 0, 0, 0.5);
		border: 1px solid rgba(255, 255, 255, 0.2);
		color: var(--color-text-primary);
		border-radius: 3px;
		font-size: 0.65rem;
		padding: 2px 4px;
		cursor: pointer;
		line-height: 1;
	}

	.reorder-btn:hover {
		background: var(--color-accent-interactive);
		color: var(--color-surface-bg);
	}

	.transition-indicator {
		position: absolute;
		transform: translateX(-50%);
		background: var(--color-surface-raised);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-secondary);
		font-size: 0.65rem;
		font-weight: 700;
		padding: 2px 5px;
		border-radius: 4px;
		cursor: pointer;
		white-space: nowrap;
		margin: 0;
		z-index: 5;
		transition:
			transform 0.15s,
			background 0.15s;
	}

	.transition-indicator:hover {
		transform: translateX(-50%) scale(1.1);
		background: var(--color-brand-primary);
	}

	.audio-lane {
		background: var(--color-surface-bg);
	}

	.waveform-simulation {
		display: flex;
		align-items: center;
		gap: 2px;
		height: 100%;
		padding: 0 4px;
	}

	.wave-bar {
		flex: 1;
		background: var(--color-accent-interactive);
		opacity: 0.75;
		border-radius: 1px;
	}

	.voice-block {
		position: absolute;
		background: var(--color-brand-primary);
		border-color: var(--color-brand-primary);
	}
</style>
