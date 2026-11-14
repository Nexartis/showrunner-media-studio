<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		encoderType: 'mac-hardware-h264' | 'prores' | 'software-h264';
	}

	let { encoderType = $bindable() }: Props = $props();
</script>

<div class="control-group">
	<h3>Output configuration</h3>
	<label>
		Video Encoder
		<select bind:value={encoderType}>
			<option value="mac-hardware-h264">VideoToolbox H.264 (requested encoder)</option>
			<option value="prores">Apple VideoToolbox ProRes 422 HQ (Broadcast Master)</option>
			<option value="software-h264">Software libx264 (CPU Fallback)</option>
		</select>
	</label>
	<div class="spec-card">
		<span class="spec-label">Target Format:</span>
		<span class="spec-value">1920x1080 24fps Progressive</span>
		<span class="spec-label">Audio Stream:</span>
		<span class="spec-value">48,000 Hz Stereo AAC (192 kbps)</span>
		<span class="spec-label">Capability:</span>
		<span class="spec-value">See Runtime details; selection is not a capability probe.</span>
		<span class="spec-label">Transitions:</span>
		<span class="spec-value">xfade + acrossfade (planned)</span>
	</div>
</div>
