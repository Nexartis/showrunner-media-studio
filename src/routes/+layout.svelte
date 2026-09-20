<script lang="ts">
	import '../app.css';
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
</script>

<svelte:head>
	<title>Showrunner Media Studio · The AI Music Video Show</title>
	<meta
		name="description"
		content="Next-generation broadcast workstation for The Showrunner: compilation NLE, 1-click flows, downloads, team, and W3C did:webvh split sheets."
	/>
</svelte:head>

{@render children()}
