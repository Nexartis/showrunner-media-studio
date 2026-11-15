<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import { page } from '$app/state';
	import { ShowrunnerMediaStudio, StudioWorkspace } from '$lib/components/studio';

	let { data } = $props();

	let isProjectMode = $derived(page.url.searchParams.has('project'));
	let authenticated = $derived(Boolean(data.user?.isAuthenticated));
	let userEmail = $derived(data.user?.email ?? null);
</script>

<svelte:head>
	<title>Showrunner Media Studio · The AI Music Video Show</title>
</svelte:head>

{#if isProjectMode}
	<StudioWorkspace
		studioEnv={data.studioEnv}
		deploymentEnv={data.deploymentEnv}
		{authenticated}
		{userEmail}
	/>
{:else}
	<ShowrunnerMediaStudio
		studioEnv={data.studioEnv}
		deploymentEnv={data.deploymentEnv}
		{authenticated}
		{userEmail}
		selection={data.selection}
	/>
{/if}
