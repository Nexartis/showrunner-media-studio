<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import {
		MEDIA_COMPILATION_TRANSITIONS,
		type MediaCompilationTransitionType
	} from '$lib/media/compilation';

	interface CreditsClip {
		title: string;
		artist: string;
		handle: string;
		handleColor: string;
		holdReasons?: string[];
		sourceKind?: 'existing-approved' | 'original';
		isPremiere?: boolean;
		durationSeconds: number;
		sourceDurationSeconds?: number;
		transitionToNext?: { type: MediaCompilationTransitionType; durationSeconds: number };
	}

	interface Props {
		clip: CreditsClip;
		loadedDraft: boolean;
	}

	let { clip = $bindable(), loadedDraft }: Props = $props();
</script>

<div class="control-group">
	<div class="inspector-header-row">
		<h3>Credits</h3>
		<span class="active-clip-pill">{clip.title}</span>
	</div>
	{#if clip.holdReasons?.length}
		<p>
			Review held · {clip.sourceKind === 'original'
				? 'Studio finishing required'
				: 'Source branding preserved'}
		</p>
		<details class="review-details">
			<summary>Why review is held</summary>
			<ul>
				{#each clip.holdReasons as reason, index (index)}<li>{reason}</li>{/each}
			</ul>
		</details>
		<p>Credit edits are draft notes, not changes to existing source labels.</p>
	{/if}

	<label>
		Song Title (Line 1)
		<input type="text" bind:value={clip.title} />
	</label>
	<label>
		Artist Name (Line 2)
		<input type="text" bind:value={clip.artist} />
	</label>
	<label>
		Social Identifier (Line 3)
		<input type="text" bind:value={clip.handle} />
	</label>

	{#if !loadedDraft}<div class="color-palette">
			<span class="field-label">Social Accent Color</span>
			<div class="swatches">
				<button
					class="swatch"
					aria-label="Pure White"
					style="background:var(--color-text-primary)"
					onclick={() => (clip.handleColor = 'var(--color-text-primary)')}
				></button>
				<button
					class="swatch"
					aria-label="Electric Cyan"
					style="background:var(--color-accent-interactive)"
					onclick={() => (clip.handleColor = 'var(--color-accent-interactive)')}
				></button>
				<button
					class="swatch"
					aria-label="Slate Grey"
					style="background:var(--color-text-secondary)"
					onclick={() => (clip.handleColor = 'var(--color-text-secondary)')}
				></button>
				<button
					class="swatch"
					aria-label="Station Coral"
					style="background:var(--color-status-danger)"
					onclick={() => (clip.handleColor = 'var(--color-status-danger)')}
				></button>
				<button
					class="swatch"
					aria-label="Gold Premiere"
					style="background:var(--color-status-warn)"
					onclick={() => (clip.handleColor = 'var(--color-status-warn)')}
				></button>
			</div>
			<p class="preview-note">
				Preview-only accent. Burned labels render in the bundled Inter face; the accent color is not
				part of the render plan.
			</p>
		</div>

		<label class="checkbox-row">
			<input
				type="checkbox"
				checked={clip.isPremiere ?? false}
				onchange={(event) => {
					clip.isPremiere = event.currentTarget.checked;
				}}
			/>
			<span>World Premiere badge (gold)</span>
		</label>{/if}

	<div class="segment-timing-box">
		<h4>Segment Timing & Trim</h4>
		<label>
			Duration Seconds: {clip.durationSeconds}s
			<input
				type="number"
				min="0.001"
				max={clip.sourceDurationSeconds ?? 20}
				step="0.001"
				bind:value={clip.durationSeconds}
			/>
		</label>
	</div>

	{#if clip.transitionToNext}
		<div class="transition-edit-box">
			<h4>Transition to Next Clip</h4>
			<label>
				Transition Style
				<select bind:value={clip.transitionToNext.type}>
					{#each MEDIA_COMPILATION_TRANSITIONS as t (t)}
						<option value={t}>{t}</option>
					{/each}
				</select>
			</label>
			<label>
				Overlap Duration: {clip.transitionToNext.durationSeconds}s
				<input
					type="range"
					min="0.25"
					max="1.5"
					step="0.25"
					bind:value={clip.transitionToNext.durationSeconds}
				/>
			</label>
		</div>
	{/if}
</div>

<style>
	.inspector-header-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 8px;
	}

	.active-clip-pill {
		font-size: 0.7rem;
		background: var(--color-surface-overlay);
		padding: 2px 8px;
		border-radius: 4px;
		color: var(--color-accent-interactive);
		max-width: 140px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.review-details {
		font-size: var(--text-sm);
	}

	.review-details summary {
		cursor: pointer;
		padding-block: 0.5rem;
	}

	.checkbox-row {
		flex-direction: row !important;
		align-items: center;
		gap: 8px;
		cursor: pointer;
	}

	.color-palette {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.field-label {
		font-size: 0.8rem;
		color: var(--color-text-muted);
	}

	.preview-note {
		margin: 0;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}

	.swatches {
		display: flex;
		gap: 8px;
	}

	.swatch {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		border: 2px solid var(--color-surface-overlay);
		cursor: pointer;
		transition: transform 0.15s;
	}

	.swatch:hover {
		transform: scale(1.15);
		border-color: var(--color-text-primary);
	}

	.segment-timing-box,
	.transition-edit-box {
		background: var(--color-surface-card);
		border: 1px solid var(--color-surface-overlay);
		border-radius: 6px;
		padding: 10px;
	}
</style>
