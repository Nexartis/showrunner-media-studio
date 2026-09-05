<script lang="ts">
	import '../app.css';
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
</script>

<svelte:head>
	<title>The AI Music Video Show Media Studio</title>
	<meta
		name="description"
		content="Local-first production studio for AI Music Video Channel media."
	/>
</svelte:head>

{@render children()}
