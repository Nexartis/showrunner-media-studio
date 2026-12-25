<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { Badge } from '$lib/components/ui';
	import { releaseMediaOnDestroy } from '$lib/studio/media-cleanup';
	import GenerationStatus from '../GenerationStatus.svelte';
	import { MAX_STUDIO_DURATION_SECONDS, MIN_STUDIO_DURATION_SECONDS } from '../prompt-composer';
	import type { StudioGenerationJob } from '../generation-mode';

	interface PromptStage {
		startSeconds: number;
		endSeconds: number;
		direction: string;
	}

	interface Props {
		jobStatus: StudioGenerationJob['status'] | null;
		generationMode: 'fixture' | 'live' | 'loading';
		candidateReady: boolean;
		qcPassed: boolean;
		hasDelivery: boolean;
		mediaUrl: string | undefined;
		byteLength: number | undefined;
		resolution: string;
		aspectRatio: string;
		durationSeconds: number;
		stages: readonly PromptStage[];
		setCollaborativeField: (field: 'resolution' | 'aspectRatio', value: string) => void;
		setDuration: (seconds: number) => void;
	}

	let {
		jobStatus,
		generationMode,
		candidateReady,
		qcPassed,
		hasDelivery,
		mediaUrl,
		byteLength,
		resolution,
		aspectRatio,
		durationSeconds,
		stages,
		setCollaborativeField,
		setDuration
	}: Props = $props();

	let videoError = $state(false);
	let videoRetry = $state(0);

	$effect(() => {
		void mediaUrl;
		videoError = false;
		videoRetry = 0;
	});
</script>

<section class="panel stage-panel" aria-labelledby="candidate-heading">
	<div class="panel-heading">
		<div>
			<span class="step-number">02</span>
			<h2 id="candidate-heading">Candidate monitor</h2>
		</div>
		{#if jobStatus}<GenerationStatus state={jobStatus} />{:else}<Badge
				>Awaiting {generationMode === 'fixture' ? 'fixture' : 'generation'}</Badge
			>{/if}
	</div>

	<div class="candidate-frame" aria-label="Generation candidate preview">
		{#if candidateReady && hasDelivery}
			{#if videoError}
				<div
					class="candidate-video-fallback"
					role="status"
					aria-label="Measured generation delivery candidate"
				>
					<p>Candidate video stream could not be loaded or decoded.</p>
					<button
						type="button"
						class="candidate-retry-btn"
						onclick={() => {
							videoError = false;
							videoRetry += 1;
						}}
					>
						Retry preview
					</button>
				</div>
			{:else}
				{#key `${mediaUrl ?? ''}:${videoRetry}`}
					<video
						use:releaseMediaOnDestroy
						controls
						muted
						preload="metadata"
						src={mediaUrl}
						aria-label="Measured generation delivery candidate"
						onerror={() => {
							videoError = true;
						}}
					></video>
				{/key}
			{/if}
			<div class="timecode">
				<span>{qcPassed ? 'MEASURED DELIVERY · QC PASSED' : 'DELIVERY CANDIDATE · QC INCOMPLETE'}</span><span
					>{((byteLength ?? 0) / 1_000_000).toFixed(1)} MB</span
				>
			</div>
		{:else}
			<div class="frame-grid"></div>
			<div class="signal signal-one"></div>
			<div class="signal signal-two"></div>
			<div class="channel-ident" aria-hidden="true">
				<span>THE AI</span><strong>MUSIC VIDEO</strong><span>CHANNEL</span>
			</div>
			<div class="timecode">
				<span>PREVIEW PLACEHOLDER</span><span>MEDIA NOT READY</span>
			</div>
		{/if}
	</div>

	{#if !candidateReady}
		<div class="transport" aria-label="Candidate controls">
			<button class="play" aria-label="Candidate preview locked" disabled>Preview locked</button>
		</div>
	{/if}

	<div class="spec-row" aria-label="Output specification">
		<label
			>Resolution<select
				value={resolution}
				onchange={(event) => setCollaborativeField('resolution', event.currentTarget.value)}
				><option value="1080p">1080p · H.264 · yuv420p (8-bit)</option></select
			></label
		>
		<label
			>Frame<select
				value={aspectRatio}
				onchange={(event) => setCollaborativeField('aspectRatio', event.currentTarget.value)}
				><option value="16:9">16:9 · landscape</option></select
			></label
		>
		<div class="duration-control">
			<div><span>Duration</span><output>{durationSeconds} seconds</output></div>
			<input
				type="range"
				min={MIN_STUDIO_DURATION_SECONDS}
				max={MAX_STUDIO_DURATION_SECONDS}
				step="1"
				value={durationSeconds}
				oninput={(event) => setDuration(Number(event.currentTarget.value))}
				aria-label="Bumper duration in seconds"
			/>
			<div class="duration-presets" aria-label="Duration presets">
				{#each [8, 12, 15, 20, 30] as seconds (seconds)}
					<button
						type="button"
						class:active={durationSeconds === seconds}
						onclick={() => setDuration(seconds)}
						>{seconds === 30 ? 'MAX · 30s' : `${seconds}s`}</button
					>
				{/each}
			</div>
			<small>
				{durationSeconds === 30
					? 'Maximum Seedance 2.5 bumper length selected.'
					: 'Every whole second from 8 through 30 is supported.'}
			</small>
		</div>
	</div>

	<div class="timeline" aria-label={`${durationSeconds} second pacing map`}>
		{#if stages.length > 0}
			<div class="timeline-stages">
				{#each stages as stage, index (`${stage.startSeconds}-${stage.endSeconds}-${stage.direction}`)}
					<div
						class={`stage-tone-${(index % 3) + 1}`}
						style={`flex: ${Math.max(stage.endSeconds - stage.startSeconds, 1)}`}
					>
						<span>{stage.startSeconds}–{stage.endSeconds}s</span>
						<strong>{stage.direction}</strong>
					</div>
				{/each}
			</div>
		{:else}
			<p class="timeline-empty">Add consecutive timing ranges in Prompt to map the pacing.</p>
		{/if}
	</div>
</section>

<style>
	.panel {
		min-width: 0;
		border: 1px solid var(--color-surface-overlay);
		border-radius: 0.8rem;
		background: linear-gradient(155deg, rgba(23, 22, 27, 0.98), rgba(14, 14, 17, 0.98));
		box-shadow: inset 0 1px rgba(255, 255, 255, 0.025);
	}
	.stage-panel {
		min-height: 610px;
		padding: 1.05rem;
		display: flex;
		flex-direction: column;
	}
	.panel-heading {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.7rem;
		margin-bottom: 1rem;
	}
	.panel-heading > div {
		display: flex;
		align-items: center;
		gap: 0.62rem;
	}
	h2 {
		font-size: 0.88rem;
		margin: 0;
		letter-spacing: 0.01em;
	}
	.step-number {
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: 0.45rem;
		color: var(--color-accent-signal);
		background: rgba(201, 255, 74, 0.08);
		border: 1px solid rgba(201, 255, 74, 0.16);
		font-size: 0.59rem;
		font-weight: 900;
	}
	.candidate-frame {
		aspect-ratio: 16/9;
		min-height: 280px;
		position: relative;
		overflow: hidden;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.55rem;
		background: radial-gradient(
			circle at 50% 42%,
			var(--color-brand-primary) 0,
			var(--color-surface-bg) 33%,
			var(--color-surface-bg) 72%
		);
		box-shadow: 0 1rem 3rem rgba(0, 0, 0, 0.35);
	}
	.candidate-frame video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
		background: var(--color-surface-bg);
	}
	.candidate-video-fallback {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-3);
		width: 100%;
		height: 100%;
		padding: var(--space-4);
		text-align: center;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		background: var(--color-surface-bg);
	}
	.candidate-video-fallback p {
		margin: 0;
	}
	.candidate-retry-btn {
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-strong);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		cursor: pointer;
	}
	.frame-grid {
		position: absolute;
		inset: 0;
		opacity: 0.16;
		background-image:
			linear-gradient(rgba(255, 255, 255, 0.16) 1px, transparent 1px),
			linear-gradient(90deg, rgba(255, 255, 255, 0.16) 1px, transparent 1px);
		background-size: 10% 10%;
		mask-image: linear-gradient(to bottom, transparent, black 30%, black 70%, transparent);
	}
	.signal {
		position: absolute;
		left: 50%;
		top: 50%;
		border: 1px solid rgba(201, 255, 74, 0.42);
		border-radius: 50%;
		transform: translate(-50%, -50%);
	}
	.signal-one {
		width: 62%;
		aspect-ratio: 1;
		box-shadow:
			0 0 5rem rgba(154, 71, 255, 0.34),
			inset 0 0 3rem rgba(201, 255, 74, 0.09);
	}
	.signal-two {
		width: 38%;
		aspect-ratio: 1;
		border-color: rgba(205, 182, 255, 0.55);
	}
	.channel-ident {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		text-align: center;
		text-shadow: 0 0 2rem rgba(255, 255, 255, 0.22);
	}
	.channel-ident span {
		font-size: clamp(0.58rem, 1vw, 0.78rem);
		letter-spacing: 0.42em;
		color: var(--color-accent-signal);
		font-weight: 900;
	}
	.channel-ident strong {
		font-size: clamp(1.15rem, 2.8vw, 2.45rem);
		line-height: 0.95;
		letter-spacing: -0.04em;
		margin: 0.3rem 0;
	}
	.timecode {
		position: absolute;
		left: 0.75rem;
		right: 0.75rem;
		top: 0.6rem;
		display: flex;
		justify-content: space-between;
		color: var(--color-text-muted);
		font-size: 0.5rem;
		letter-spacing: 0.13em;
		pointer-events: none;
	}
	.transport {
		display: grid;
		grid-template-columns: 1fr;
		gap: 0.45rem;
		margin: 0.65rem 0;
	}
	.transport button {
		border: 1px solid var(--color-surface-raised);
		color: var(--color-text-muted);
		background: var(--color-surface-inset);
		border-radius: 0.4rem;
		min-height: 2rem;
		font-size: 0.62rem;
	}
	.transport .play {
		color: var(--color-text-primary);
		font-weight: 700;
	}
	.transport button:disabled {
		opacity: 0.45;
	}
	.spec-row {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 0.55rem;
	}
	.spec-row label {
		display: flex;
		flex-direction: column;
		gap: 0.38rem;
		color: var(--color-text-muted);
		font-size: 0.66rem;
		font-weight: 750;
		letter-spacing: 0.03em;
	}
	select {
		width: 100%;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.55rem;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.65rem 0.7rem;
		font-size: 0.76rem;
		line-height: 1.5;
	}
	input {
		width: 100%;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.55rem;
		background: var(--color-surface-bg);
		color: var(--color-text-primary);
		padding: 0.65rem 0.7rem;
		font-size: 0.76rem;
		line-height: 1.5;
	}
	.spec-row select {
		padding: 0.5rem;
		font-size: 0.66rem;
	}
	.duration-control {
		grid-column: 1 / -1;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0.7rem;
		border: 1px solid var(--color-surface-raised);
		border-radius: 0.62rem;
		background: var(--color-surface-bg);
	}
	.duration-control > div:first-child {
		display: flex;
		justify-content: space-between;
		align-items: center;
		color: var(--color-text-muted);
		font-size: 0.62rem;
		font-weight: 750;
	}
	.duration-control output {
		color: var(--color-accent-signal);
		font-size: 0.72rem;
		font-weight: 850;
	}
	.duration-control input[type='range'] {
		height: 0.34rem;
		padding: 0;
		border: 0;
		accent-color: var(--color-accent-signal);
		cursor: pointer;
	}
	.duration-presets {
		display: flex;
		gap: 0.35rem;
		flex-wrap: wrap;
	}
	.duration-presets button {
		flex: 1 1 auto;
		min-width: 2.8rem;
		border: 1px solid var(--color-border-strong);
		border-radius: 0.36rem;
		background: var(--color-surface-inset);
		color: var(--color-text-secondary);
		padding: 0.34rem 0.42rem;
		font-size: 0.55rem;
		font-weight: 800;
		cursor: pointer;
	}
	.duration-presets button.active {
		border-color: rgba(201, 255, 74, 0.45);
		background: rgba(201, 255, 74, 0.09);
		color: var(--color-accent-signal);
	}
	.duration-control small {
		color: var(--color-text-muted);
		font-size: 0.54rem;
	}
	.timeline {
		margin-top: auto;
		padding-top: 0.85rem;
	}
	.timeline-stages {
		display: flex;
		gap: 0.18rem;
		min-height: 3.5rem;
	}
	.timeline-stages > div {
		display: flex;
		min-width: 0;
		flex-direction: column;
		justify-content: space-between;
		gap: 0.28rem;
		padding: 0.48rem;
		border-radius: 0.42rem;
		background: rgba(110, 55, 185, 0.18);
		border-top: 0.28rem solid var(--color-brand-primary);
	}
	.timeline-stages > div.stage-tone-1 {
		background: rgba(201, 255, 74, 0.07);
		border-color: var(--color-accent-signal);
	}
	.timeline-stages > div.stage-tone-3 {
		background: rgba(181, 141, 255, 0.11);
		border-color: var(--color-brand-accent);
	}
	.timeline-stages span {
		color: var(--color-text-secondary);
		font-size: 0.5rem;
		font-weight: 800;
	}
	.timeline-stages strong {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		color: var(--color-text-secondary);
		font-size: 0.54rem;
		line-height: 1.35;
	}
	.timeline-empty {
		margin: 0;
		padding: 0.65rem;
		border: 1px dashed var(--color-border-strong);
		border-radius: 0.5rem;
		color: var(--color-text-muted);
		font-size: 0.58rem;
	}
	input:focus,
	select:focus {
		border-color: var(--color-accent-signal);
		outline: 2px solid rgba(201, 255, 74, 0.12);
	}
	@media (max-width: 780px) {
		.stage-panel {
			min-height: auto;
		}
		.candidate-frame {
			min-height: 0;
		}
		.spec-row {
			grid-template-columns: 1fr;
		}
	}
</style>
