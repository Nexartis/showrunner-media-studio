<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	interface Props {
		commandSource: 'connecting' | 'live' | 'preview';
		commandNotice: string;
	}

	let { commandSource, commandNotice }: Props = $props();
</script>

{#if commandSource === 'live'}
	<p class="preview-note live" role="note">
		Live Showrunner submissions. Team and Split Sheets remain preview until their live APIs are
		bound.
	</p>
{:else if commandSource === 'connecting'}
	<p class="preview-note" role="status">Connecting to Showrunner…</p>
{:else}
	<p class="preview-note" role="note">
		Preview workspace · {commandNotice} The live weekly intake and SIGNAL validation live in Branding
		Review.
	</p>
{/if}
