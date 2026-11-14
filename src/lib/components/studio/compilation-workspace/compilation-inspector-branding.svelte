<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		loadedDraft: boolean;
		stationBugPosition: 'top-right' | 'top-left';
		stationBugColor: 'coral' | 'white';
		stationBugHeight: number;
	}

	let {
		loadedDraft,
		stationBugPosition = $bindable(),
		stationBugColor = $bindable(),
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
				<option value="top-right">Top-Right (x=W-w-64, y=48)</option>
				<option value="top-left">Top-Left (x=64, y=48)</option>
				<option value="bottom-right">Bottom-Right (x=W-w-64, y=H-h-48)</option>
				<option value="bottom-left">Bottom-Left (x=64, y=H-h-48)</option>
			</select>
		</label>
		<label>
			Color Variant
			<select bind:value={stationBugColor}>
				<option value="coral">Station Coral/Rose (var(--color-status-danger))</option>
				<option value="white">Monochrome White (var(--color-text-primary))</option>
			</select>
		</label>
		<label>
			Height Pixels: {stationBugHeight}px
			<input type="range" min="40" max="120" bind:value={stationBugHeight} />
		</label>
		<div class="spec-card">
			<span class="spec-label">Bug Asset:</span>
			<span class="spec-value">static/assets/ai-logo-coral.png</span>
			<span class="spec-label">Composite Mode:</span>
			<span class="spec-value">Alpha Overlay (Continuous across transitions)</span>
		</div>
	{/if}
</div>
