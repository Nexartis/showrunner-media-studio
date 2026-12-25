<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { page } from '$app/state';
	import ShowrunnerMediaStudio from '$lib/components/studio/ShowrunnerMediaStudio.svelte';

	let { data } = $props();

	let isProjectMode = $derived(page.url.searchParams.has('project'));
	let authenticated = $derived(Boolean(data.user?.isAuthenticated));
	let userEmail = $derived(data.user?.email ?? null);
</script>

<svelte:head>
	<title>Showrunner Media Studio</title>
</svelte:head>

{#if isProjectMode}
	{#await import('$lib/components/studio/StudioWorkspace.svelte') then { default: StudioWorkspace }}
		<StudioWorkspace
			studioEnv={data.studioEnv}
			deploymentEnv={data.deploymentEnv}
			{authenticated}
			{userEmail}
		/>
	{/await}
{:else}
	<ShowrunnerMediaStudio
		studioEnv={data.studioEnv}
		deploymentEnv={data.deploymentEnv}
		{authenticated}
		{userEmail}
		selection={data.selection}
	/>
{/if}
