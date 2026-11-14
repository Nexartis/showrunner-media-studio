<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		loadedDraft: boolean;
		stationBugPosition: 'top-right' | 'top-left';
		stationBugHeight: number;
	}

	let {
		loadedDraft,
		stationBugPosition = $bindable(),
		stationBugHeight = $bindable()
	}: Props = $props();
</script>

<div class="control-group">
	<h3>Station Bug (Continuous Identification)</h3>
	{#if loadedDraft}<p>
			Source branding is preserved. To change the animated logo or labels, finish the clip in Media
			Studio before replacing its source. This draft does not add another overlay.
		</p>{:else}
		<label>
			Position
			<select bind:value={stationBugPosition}>
				<option value="top-right">Top-right (x=W-w-64, y=48)</option>
				<option value="top-left">Top-left (x=64, y=48)</option>
				<option value="bottom-right">Bottom-right (x=W-w-64, y=H-h-48)</option>
				<option value="bottom-left">Bottom-left (x=64, y=H-h-48)</option>
			</select>
		</label>
		<label>
			Height pixels: {stationBugHeight}px
			<input type="range" min="40" max="120" bind:value={stationBugHeight} />
		</label>
		<p class="bug-note">
			Color is fixed: the renderer composites the bundled coral bug asset. A color variant is not
			part of the render plan.
		</p>
		<div class="spec-card">
			<span class="spec-label">Bug asset:</span>
			<span class="spec-value">static/assets/ai-logo-coral.png</span>
			<span class="spec-label">Composite mode:</span>
			<span class="spec-value">Alpha overlay (continuous across transitions)</span>
		</div>
	{/if}
</div>

<style>
	.bug-note {
		margin: 0;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
</style>
