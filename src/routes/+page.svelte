<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { page } from '$app/state';
	import { ShowrunnerMediaStudio, StudioWorkspace } from '$lib/components/studio';

	let isProjectMode = $derived(page.url.searchParams.has('project'));
</script>

<svelte:head>
	<title>Showrunner Media Studio · The AI Music Video Show</title>
</svelte:head>

{#if isProjectMode}
	<StudioWorkspace />
{:else}
	<ShowrunnerMediaStudio />
{/if}
