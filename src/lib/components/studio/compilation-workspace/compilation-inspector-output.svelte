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
		Video encoder
		<select bind:value={encoderType}>
			<option value="mac-hardware-h264"
				>VideoToolbox H.264 (requested; falls back to libx264 off macOS)</option
			>
			<option value="prores">ProRes 422 HQ (archival master)</option>
			<option value="software-h264">Software libx264 (CPU fallback)</option>
		</select>
	</label>
	<div class="spec-card">
		<span class="spec-label">Target format:</span>
		<span class="spec-value">1920×1080 24 fps progressive</span>
		<span class="spec-label">Audio stream:</span>
		<span class="spec-value">48,000 Hz stereo AAC (192 kbps)</span>
		<span class="spec-label">Capability:</span>
		<span class="spec-value">See Runtime details; the selection is a request, not a probe.
			Final Review owns the render values.</span>
		<span class="spec-label">Transitions:</span>
		<span class="spec-value">xfade + acrossfade</span>
	</div>
</div>
