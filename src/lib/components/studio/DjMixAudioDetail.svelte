<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { waveformOverviewPoints } from './dj-mix-editor';
	import { validateAudioDetail, type AudioDetail } from '$lib/dj-mix/audio-detail';
	import type { DjMixAudioSource } from '$lib/dj-mix/contracts';
	interface SegmentInput {
		firstTime: number;
		lastTime: number;
		firstBeat: number;
		lastBeat: number;
		beatsPerBar: number;
		phraseBars: number;
	}
	interface Props {
		visible: boolean;
		linkedStart: number;
		linkedEnd: number;
		overview: [number, number][];
		followPlayback: boolean;
		onFollowChange: (value: boolean) => void;
		onWindowChange: (start: number, end: number) => void;
		onCenter: () => void;
		projectId: string;
		source: DjMixAudioSource;
		currentTime: number;
		fps: number;
		normalize: boolean;
		analysisLabel?: string;
		onSeek: (seconds: number) => void;
		onAddSegment: (input: SegmentInput) => void;
		onAddMarker: (input: { timeSeconds: number; kind: string; label: string }) => void;
		timingRows?: Array<{ id: string; label: string; timeSeconds: number }>;
		timingPoints?: Array<{ timeSeconds: number; kind: string }>;
		onRemoveTiming: (id: string) => void;
	}
	let {
		visible,
		linkedStart,
		linkedEnd,
		overview,
		followPlayback,
		onFollowChange,
		onWindowChange,
		onCenter,
		projectId,
		source,
		currentTime,
		fps,
		normalize,
		analysisLabel = 'Not measured',
		onSeek,
		onAddSegment,
		onAddMarker,
		timingRows = [],
		timingPoints = [],
		onRemoveTiming
	}: Props = $props();
	let expanded = $state(true),
		detail = $state<AudioDetail | null>(null),
		loading = $state(false),
		error = $state('');
	let windowSeconds = $state(10),
		windowStart = $state(0),
		sequence = 0;
	let firstTime = $state(0),
		lastTime = $state(8),
		firstBeat = $state(0),
		lastBeat = $state(16),
		beatsPerBar = $state(4),
		phraseBars = $state(8),
		confirmed = $state(false);
	let markerKind = $state('section'),
		markerLabel = $state(''),
		markerConfirmed = $state(false);
	const sourceIdentity = $derived(`${projectId}:${source.sha256}`);

	const windowEnd = $derived(linkedEnd);
	const sharedLength = $derived(Math.max(0.01, linkedEnd - linkedStart));
	const overviewPoints = $derived.by(() => {
		const from = Math.floor((linkedStart / source.durationSeconds) * overview.length);
		const until = Math.min(
			overview.length,
			Math.ceil((linkedEnd / source.durationSeconds) * overview.length)
		);
		return waveformOverviewPoints(overview.slice(from, until), 1600);
	});
	$effect(() => {
		const start = linkedStart,
			end = linkedEnd,
			identity = sourceIdentity;
		void identity;
		windowStart = start;
		windowSeconds = end - start;
		sequence++;
		detail = null;
		if (!visible || !expanded || end - start > 120.001) return;
		const timer = setTimeout(() => void loadWindow(), 350);
		return () => clearTimeout(timer);
	});
	const waveform = $derived.by(() => {
		if (!detail?.waveform.length) return '';
		const bins = detail.waveform,
			step = Math.max(1, Math.ceil(bins.length / 1600));
		const points: string[] = [];
		for (let i = 0; i < bins.length; i += step) {
			let min = 0,
				max = 0;
			for (let j = i; j < Math.min(i + step, bins.length); j++) {
				min = Math.min(min, bins[j][0]);
				max = Math.max(max, bins[j][1]);
			}
			const x = (i / Math.max(1, bins.length - 1)) * 1000;
			points.push(`${x},${60 - max * 54} ${x},${60 - min * 54}`);
		}
		return points.join(' ');
	});
	const energy = $derived(
		detail?.frames
			.map((f, i, all) => `${(i / Math.max(1, all.length - 1)) * 1000},${118 - f.rms * 110}`)
			.join(' ') ?? ''
	);
	const currentFrame = $derived(
		detail?.frames[
			Math.max(
				0,
				Math.min(
					(detail?.frames.length ?? 1) - 1,
					Math.floor((currentTime - (detail?.startSeconds ?? 0)) / 0.01)
				)
			)
		]
	);
	const playhead = $derived(
		detail
			? ((currentTime - detail.startSeconds) /
					Math.max(0.01, detail.endSeconds - detail.startSeconds)) *
					100
			: -1
	);
	async function loadWindow() {
		const requestId = ++sequence,
			project = projectId,
			sourceSha = source.sha256;
		const length = Math.max(0.01, Math.min(120, Number(windowSeconds) || 10));
		const start = Math.max(0, Math.min(source.durationSeconds - 0.01, Number(windowStart) || 0));
		const end = Math.min(source.durationSeconds, start + length);
		windowStart = start;
		loading = true;
		error = '';
		try {
			const response = await fetch('/api/local/audio-analysis/detail', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: project,
					startSeconds: start,
					endSeconds: end
				})
			});
			const result = await response.json();
			if (!response.ok || !result.ok)
				throw Error(
					result.message ?? result.error?.message ?? 'Detailed audio analysis unavailable.'
				);
			if (requestId === sequence && projectId === project && source.sha256 === sourceSha) {
				if (result.detail?.sourceSha256 !== sourceSha)
					throw Error('Detailed audio source changed; reload the saved project.');
				validateAudioDetail(result.detail);
				detail = result.detail;
			}
		} catch (cause) {
			if (requestId === sequence) error = cause instanceof Error ? cause.message : String(cause);
		} finally {
			if (requestId === sequence) loading = false;
		}
	}
	function centerWindow() {
		onCenter();
	}
	function changeWindowLength(length: number) {
		const start = Math.max(0, Math.min(source.durationSeconds - length, linkedStart));
		onWindowChange(start, Math.min(source.durationSeconds, start + length));
	}

	function seekDetail(event: MouseEvent) {
		if (!detail) return;
		const rect =
			event.currentTarget instanceof Element ? event.currentTarget.getBoundingClientRect() : null;
		if (rect?.width)
			onSeek(
				detail.startSeconds +
					Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) *
						(detail.endSeconds - detail.startSeconds)
			);
	}
	function addSegment() {
		error = '';
		try {
			if (!confirmed)
				throw Error('Listen and confirm both beat anchors before saving a timing segment.');
			onAddSegment({
				firstTime,
				lastTime,
				firstBeat,
				lastBeat,
				beatsPerBar,
				phraseBars
			});
			confirmed = false;
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}
	function addMarker() {
		error = '';
		try {
			if (!markerConfirmed || !markerLabel.trim())
				throw Error('Name and confirm this cue after listening.');
			onAddMarker({
				timeSeconds: currentTime,
				kind: markerKind,
				label: markerLabel.trim()
			});
			markerConfirmed = false;
			markerLabel = '';
		} catch (cause) {
			error = cause instanceof Error ? cause.message : String(cause);
		}
	}
	$effect(() => {
		const identity = sourceIdentity;
		void identity;
		const duration = untrack(() => source.durationSeconds);
		sequence++;
		loading = false;
		detail = null;
		error = '';
		windowStart = 0;
		firstTime = 0;
		lastTime = Math.min(8, duration);
		firstBeat = 0;
		lastBeat = 16;
		beatsPerBar = 4;
		phraseBars = 8;
		confirmed = false;
		markerConfirmed = false;
		markerLabel = '';
	});
	$effect(() => {
		void firstTime;
		void lastTime;
		void firstBeat;
		void lastBeat;
		void beatsPerBar;
		void phraseBars;
		confirmed = false;
	});
	$effect(() => {
		void currentTime;
		void markerKind;
		void markerLabel;
		markerConfirmed = false;
	});
	function waveformKey(event: KeyboardEvent) {
		if (!detail || !['ArrowLeft', 'ArrowRight', 'Home', 'End', ' '].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		const time =
			event.key === 'Home'
				? detail.startSeconds
				: event.key === 'End'
					? detail.endSeconds
					: currentTime +
						(event.key === 'ArrowLeft' ? -1 / fps : event.key === 'ArrowRight' ? 1 / fps : 0);
		onSeek(Math.max(detail.startSeconds, Math.min(detail.endSeconds, time)));
	}
</script>

<details
	class="audio-detail"
	bind:open={expanded}
	ontoggle={(event) => {
		const open = event.currentTarget.open;
		expanded = open;
		if (open && !detail && !loading && sharedLength <= 120) void loadWindow();
	}}
>
	<summary>Audio details &amp; musical timing</summary>
	<div class="controls">
		<label
			>Playhead seconds<input
				type="number"
				min="0"
				max={source.durationSeconds}
				step="0.001"
				value={currentTime.toFixed(3)}
				onchange={(e) => onSeek(Number(e.currentTarget.value))}
			/></label
		>
		<button onclick={() => onSeek(currentTime - 1 / fps)} aria-label="Previous output frame"
			>−1 frame</button
		>
		<button onclick={() => onSeek(currentTime + 1 / fps)} aria-label="Next output frame"
			>+1 frame</button
		>
		<span>Frame {Math.round(currentTime * fps)} · {fps} fps</span>

		<label
			>Shared window<select
				aria-label="Shared audio window length"
				value={sharedLength <= 120 ? Math.round(sharedLength) : 0}
				onchange={(e) => {
					const length = Number(e.currentTarget.value);
					changeWindowLength(length || source.durationSeconds);
				}}
				><option value={0}>Full mix / timeline zoom</option><option value={2}>2 seconds</option
				><option value={5}>5 seconds</option><option value={10}>10 seconds</option><option
					value={30}>30 seconds</option
				><option value={60}>60 seconds</option><option value={120}>120 seconds</option></select
			></label
		>
		<label
			>Window start<input
				type="number"
				min="0"
				max={Math.max(0, source.durationSeconds - 0.01)}
				step="0.01"
				value={linkedStart.toFixed(3)}
				onchange={(e) =>
					onWindowChange(
						Number(e.currentTarget.value),
						Number(e.currentTarget.value) + sharedLength
					)}
			/></label
		>
		<button onclick={centerWindow} disabled={loading}>Center on playhead</button><button
			onclick={() => void loadWindow()}
			disabled={loading || windowEnd <= windowStart || sharedLength > 120}
			>{loading ? 'Measuring…' : 'Measure window'}</button
		>

		<label
			><input
				type="checkbox"
				checked={followPlayback}
				onchange={(e) => onFollowChange(e.currentTarget.checked)}
			/>Follow playback in both views</label
		>
	</div>
	<p class="measurement" aria-label="Shared waveform viewport">
		Recording {linkedStart.toFixed(3)}–{linkedEnd.toFixed(3)} s · linked to layer timeline
	</p>
	{#if sharedLength > 120}
		{#if overviewPoints}<div class="waveform" aria-label="Linked measured recording overview">
				<svg viewBox="0 0 1000 44" preserveAspectRatio="none" aria-hidden="true"
					><polyline class="wave" points={overviewPoints} /></svg
				>{#if currentTime >= linkedStart && currentTime <= linkedEnd}<span
						class="head"
						style:left={`${((currentTime - linkedStart) / sharedLength) * 100}%`}
					></span>{/if}
			</div>{/if}
		<p>
			Full recording overview. Zoom to 120 seconds or less for detailed energy and timing
			measurements.
		</p>
	{/if}
	{#if detail}
		<div
			class="waveform"
			role="slider"
			tabindex="0"
			onclick={seekDetail}
			onkeydown={waveformKey}
			aria-label="Seek within detailed waveform"
			aria-valuemin={detail.startSeconds}
			aria-valuemax={detail.endSeconds}
			aria-valuenow={Math.max(detail.startSeconds, Math.min(detail.endSeconds, currentTime))}
			aria-valuetext={`${currentTime.toFixed(3)} seconds`}
		>
			<svg viewBox="0 0 1000 120" preserveAspectRatio="none" aria-hidden="true"
				>{#each timingPoints
					.filter((point) => point.timeSeconds >= detail!.startSeconds && point.timeSeconds <= detail!.endSeconds)
					.slice(0, 500) as point, index (index)}<line
						x1={((point.timeSeconds - detail.startSeconds) /
							(detail.endSeconds - detail.startSeconds)) *
							1000}
						x2={((point.timeSeconds - detail.startSeconds) /
							(detail.endSeconds - detail.startSeconds)) *
							1000}
						y1="0"
						y2="120"
						stroke="var(--color-accent-interactive)"
						stroke-width="1"
						opacity="0.45"
					/>{/each}<polyline class="wave" points={waveform} /><polyline
					class="rms"
					points={energy}
				/></svg
			>
			{#if playhead >= 0 && playhead <= 100}<span class="head" style:left={`${playhead}%`}
				></span>{/if}
		</div>
		<p class="measurement">
			{detail.startSeconds.toFixed(3)}–{detail.endSeconds.toFixed(3)} s · 10 ms windows · 8 kHz analysis
			clock
		</p>
		{#if currentFrame && currentTime >= detail.startSeconds && currentTime < detail.endSeconds}<p
				class="meter"
			>
				RMS {currentFrame.rms.toFixed(4)} ({currentFrame.rms > 0
					? (20 * Math.log10(currentFrame.rms)).toFixed(1)
					: '−∞'} dBFS) · analysis sample peak {currentFrame.peak.toFixed(4)} · low {currentFrame.low.toFixed(
					4
				)} · mid {currentFrame.mid.toFixed(4)} · high
				{currentFrame.high.toFixed(4)} · energy rise {currentFrame.onset.toFixed(4)}
			</p>{/if}
	{/if}
	<p>Thin teal grid lines are confirmed timing only. The orange line is measured RMS energy.</p>
	<details class="advanced">
		<summary>Recording source and analysis details</summary>
		<p>
			Measured audio and confirmed musical cues use the continuous recording clock. Onset energy
			rises are not detected beats or lyrics.
		</p>
		<dl class="facts">
			<div>
				<dt>Original source</dt>
				<dd>
					{source.codec} · {source.sampleRate.toLocaleString()} Hz · {source.channels}
					channels · {source.bitDepth ?? 'unknown'} bit
				</dd>
			</div>
			<div>
				<dt>Duration</dt>
				<dd>{source.durationSeconds.toFixed(3)} s</dd>
			</div>
			<div>
				<dt>Audio gain</dt>
				<dd>
					{normalize
						? 'Normalization enabled for export'
						: 'Recording levels preserved; AAC export encoding'}
				</dd>
			</div>
			<div>
				<dt>Overview analysis</dt>
				<dd>{analysisLabel}</dd>
			</div>
		</dl>
		<details>
			<summary>Source integrity</summary><code>{source.sha256}</code>
			<p>
				{source.byteLength.toLocaleString()} bytes · {source.filePath.split('/').at(-1)}
			</p>
		</details>
	</details>
	<details class="advanced">
		<summary>Confirm beat / bar / phrase anchors</summary>
		<p>
			Enter two beat anchors you checked by listening. Beat positions are zero-based: beat 0 is bar
			1 beat 1. Timing is interpolated only between these anchors; no extrapolation or automatic
			downbeat claim.
		</p>
		<div class="grid">
			<label
				>First anchor time (s)<input
					type="number"
					min="0"
					max={source.durationSeconds}
					step="0.001"
					bind:value={firstTime}
				/></label
			><button
				onclick={() => {
					firstTime = currentTime;
					confirmed = false;
				}}>First anchor at playhead</button
			>
			<label
				>First beat position<input type="number" min="0" step="1" bind:value={firstBeat} /></label
			>
			<label
				>Last anchor time (s)<input
					type="number"
					min="0"
					max={source.durationSeconds}
					step="0.001"
					bind:value={lastTime}
				/></label
			><button
				onclick={() => {
					lastTime = currentTime;
					confirmed = false;
				}}>Last anchor at playhead</button
			>
			<label>Last beat position<input type="number" min="0" step="1" bind:value={lastBeat} /></label
			>
			<label
				>Beats per bar<input
					type="number"
					min="1"
					max="16"
					step="1"
					bind:value={beatsPerBar}
				/></label
			>
			<label
				>Bars per phrase<select bind:value={phraseBars}
					><option value={8}>8</option><option value={16}>16</option><option value={32}>32</option
					></select
				></label
			>
		</div>
		<p>
			Anchor-derived tempo: {lastTime > firstTime && lastBeat > firstBeat
				? (((lastBeat - firstBeat) / (lastTime - firstTime)) * 60).toFixed(3)
				: '—'} BPM within this bounded segment.
		</p>
		<label class="check"
			><input type="checkbox" bind:checked={confirmed} />I listened and confirmed these anchors,
			meter and grouping</label
		>
		<button onclick={addSegment} disabled={!confirmed}>Add confirmed timing segment</button>
	</details>
	<details class="advanced">
		<summary>Confirm section and blend cues</summary>
		<div class="controls">
			<label
				>Cue type<select bind:value={markerKind}
					><option value="section">Section</option><option value="track-in">Track in</option><option
						value="track-out">Track out</option
					><option value="blend-start">Blend start</option><option value="blend-end"
						>Blend end</option
					></select
				></label
			><label>Cue name<input bind:value={markerLabel} placeholder="e.g. breakdown begins" /></label>
		</div>
		<label class="check"
			><input type="checkbox" bind:checked={markerConfirmed} />I confirmed this cue at {currentTime.toFixed(
				3
			)} s by listening</label
		>
		<button onclick={addMarker} disabled={!markerConfirmed || !markerLabel.trim()}
			>Add confirmed cue at playhead</button
		>
	</details>
	{#if timingRows.length}<ul>
			{#each timingRows as row (row.id)}<li>
					<button onclick={() => onSeek(row.timeSeconds)}>{row.label}</button><button
						onclick={() => onRemoveTiming(row.id)}
						aria-label={`Remove ${row.label}`}>Remove</button
					>
				</li>{/each}
		</ul>{/if}
	<p>
		These edits stay unsaved until the project is saved. They do not alter the recording, identify
		tracks or align lyrics.
	</p>
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</details>

<style>
	.audio-detail {
		flex: 0 1 auto;
		min-height: 2.75rem;
		max-height: none;
		overflow-y: auto;
		overscroll-behavior: contain;
		margin: 0;
		padding: 0.65rem 0.85rem;
		background: var(--color-surface-card);
		border: 0;
		border-radius: var(--radius-none);
		color: var(--color-text-primary);
	}
	.advanced {
		margin: 0.5rem 0;
	}
	.audio-detail summary {
		cursor: pointer;
		font-weight: 650;
	}
	.audio-detail p {
		font-size: 0.8rem;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}
	.measurement {
		margin: 0.25rem 0;
	}
	.controls,
	.grid {
		display: flex;
		flex-wrap: wrap;
		align-items: end;
		gap: 0.35rem;
		margin: 0.35rem 0;
	}
	.grid > * {
		flex: 1 1 150px;
	}
	.controls label,
	.grid label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.75rem;
	}
	.audio-detail input:not([type='checkbox']),
	.audio-detail select {
		min-width: 0;
		width: 6.5rem;
		padding: 0.3rem;
		color: var(--color-text-primary);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
	}
	.audio-detail button {
		padding: 0.35rem 0.45rem;
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-sm);
		background: var(--color-surface-raised);
		color: var(--color-text-primary);
		cursor: pointer;
	}
	.audio-detail button:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.audio-detail button:focus-visible,
	.audio-detail input:focus-visible,
	.audio-detail select:focus-visible {
		outline: 2px solid var(--color-accent-interactive);
		outline-offset: 2px;
	}
	.check {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		font-size: 0.8rem;
		margin: 0.8rem 0;
	}
	.facts {
		display: flex;
		flex-wrap: wrap;
		gap: 1rem;
	}
	.facts dt {
		color: var(--color-text-muted);
		font-size: 0.7rem;
	}
	.facts dd {
		margin: 0.25rem 0;
		font-size: 0.8rem;
	}
	.audio-detail code {
		overflow-wrap: anywhere;
		font-size: 0.7rem;
	}
	.waveform {
		display: block;
		width: 100%;
		height: 96px;
		position: relative;
		overflow: hidden;
		padding: 0 !important;
		background: var(--color-surface-sunken) !important;
	}
	.waveform svg {
		width: 100%;
		height: 100%;
	}
	.wave {
		fill: none;
		stroke: var(--color-accent-interactive);
		stroke-width: 0.8;
	}
	.rms {
		fill: none;
		stroke: var(--color-accent-signal);
		stroke-width: 1.4;
	}
	.head {
		position: absolute;
		top: 0;
		bottom: 0;
		width: 2px;
		background: var(--color-accent-interactive);
		pointer-events: none;
	}
	.audio-detail .meter {
		font-family: monospace;
		font-size: 0.72rem;
	}
	.error {
		color: var(--color-status-danger) !important;
	}
	.audio-detail li {
		display: flex;
		justify-content: space-between;
		gap: 0.6rem;
		align-items: center;
		margin: 0.4rem 0;
		font-size: 0.8rem;
	}
</style>
