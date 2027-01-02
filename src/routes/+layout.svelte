<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import '../app.css';
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();

	onMount(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'r') {
				event.preventDefault();
				window.location.reload();
			}
		};
		window.addEventListener('keydown', onKeyDown);

		const boot = document.getElementById('studio-boot');
		if (boot) {
			requestAnimationFrame(() => {
				boot.classList.add('is-leaving');
				window.setTimeout(() => boot.remove(), 420);
			});
		}

		return () => {
			window.removeEventListener('keydown', onKeyDown);
		};
	});
</script>

<svelte:head>
	<title>Showrunner Media Studio</title>
	<meta
		name="description"
		content="Preview music videos, verify creator credits and build a show for your team to review."
	/>
</svelte:head>

{@render children()}
