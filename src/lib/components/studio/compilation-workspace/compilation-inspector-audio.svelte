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
	<h3>Voiceover & Auto-Ducking (DSP Graph)</h3>
	<label class="checkbox-row">
		<input type="checkbox" bind:checked={autoDucking} />
		<span>Enable Sidechain Compression</span>
	</label>
	<p class="hint-text">
		Automatically attenuates video music bed whenever speech is detected on A2.
	</p>
	<label>
		Ducking Attenuation Depth: {duckingAmountDb} dB
		<input type="range" min="-24" max="-6" bind:value={duckingAmountDb} />
	</label>
	<label class="checkbox-row">
		<input type="checkbox" bind:checked={loudnessNormalize} />
		<span>EBU R128 Broadcast Loudness Normalization (-14 LUFS)</span>
	</label>
	<div class="spec-card">
		<span class="spec-label">DSP Filter:</span>
		<span class="spec-value">sidechaincompress=threshold=0.03:ratio=8</span>
		<span class="spec-label">Attack/Release:</span>
		<span class="spec-value">20ms attack / 300ms release</span>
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
		color: var(--color-text-faint);
		margin: 0;
		line-height: 1.4;
	}
</style>
