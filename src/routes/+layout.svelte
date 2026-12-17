<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import '../app.css';
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();

	onMount(() => {
		const boot = document.getElementById('studio-boot');
		if (!boot) return;
		requestAnimationFrame(() => {
			boot.classList.add('is-leaving');
			window.setTimeout(() => boot.remove(), 420);
		});
	});
</script>

<svelte:head>
	<title>Showrunner Media Studio</title>
	<meta
		name="description"
		content="Next-generation broadcast workstation for The Showrunner: compilation NLE, 1-click flows, downloads, team, and W3C did:webvh split sheets."
	/>
</svelte:head>

{@render children()}
