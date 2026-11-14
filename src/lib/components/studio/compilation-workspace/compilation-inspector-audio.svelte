<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		autoDucking: boolean;
		duckingAmountDb: number;
		loudnessNormalize: boolean;
	}

	let {
		autoDucking = $bindable(),
		duckingAmountDb = $bindable(),
		loudnessNormalize = $bindable()
	}: Props = $props();
</script>

<div class="control-group">
	<h3>Voiceover and auto-ducking (preview)</h3>
	<label class="checkbox-row">
		<input type="checkbox" bind:checked={autoDucking} />
		<span>Enable sidechain ducking preview (Final Review owns the render values)</span>
	</label>
	<p class="hint-text">
		Attenuates the music bed whenever a voiceover track is present. The renderer applies one fixed
		curve; only on/off is carried by the plan.
	</p>
	<label aria-disabled="true">
		Ducking attenuation depth: {duckingAmountDb} dB (renderer fixed)
		<input
			type="range"
			min="-24"
			max="-6"
			bind:value={duckingAmountDb}
			disabled
			aria-describedby="ducking-fixed-note"
		/>
	</label>
	<p id="ducking-fixed-note" class="hint-text">
		The renderer uses sidechaincompress threshold 0.03, ratio 8, 20 ms attack and 300 ms release.
		The slider is a preference only and is not sent to the render.
	</p>
	<label class="checkbox-row">
		<input type="checkbox" bind:checked={loudnessNormalize} />
		<span>Normalize loudness (target chosen in Final Review)</span>
	</label>
	<div class="spec-card">
		<span class="spec-label">DSP filter:</span>
		<span class="spec-value">sidechaincompress=threshold=0.03:ratio=8</span>
		<span class="spec-label">Attack/release:</span>
		<span class="spec-value">20 ms / 300 ms</span>
	</div>
</div>

<style>
	.checkbox-row {
		flex-direction: row !important;
		align-items: center;
		gap: 8px;
		cursor: pointer;
	}

	.hint-text {
		font-size: 0.72rem;
		color: var(--color-text-muted);
		margin: 0;
		line-height: 1.4;
	}
</style>
