<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	export type StudioIconName =
		'close' | 'play' | 'pause' | 'back' | 'forward' | 'start' | 'copy' | 'settings' | 'command';
	let { name, size = 16 }: { name: StudioIconName; size?: number } = $props();
	const paths: Record<StudioIconName, string> = {
		close: 'M6 6l12 12M18 6L6 18',
		play: 'M8 5l11 7-11 7z',
		pause: 'M8 5v14M16 5v14',
		back: 'M15 5l-7 7 7 7',
		forward: 'M9 5l7 7-7 7',
		start: 'M5 5v14M18 5l-9 7 9 7z',
		copy: 'M9 9h11v11H9zM15 9V4H4v11h5',
		settings: 'M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M10 15v6',
		command: 'M4 4h16v16H4zM8 8l3 4-3 4M13 16h3'
	};
</script>

<svg
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="1.7"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	focusable="false"><path d={paths[name]} /></svg
>
