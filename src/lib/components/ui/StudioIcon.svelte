<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	export type StudioIconName =
		| 'close'
		| 'play'
		| 'pause'
		| 'back'
		| 'forward'
		| 'start'
		| 'copy'
		| 'settings'
		| 'command'
		| 'info'
		| 'arrow-up'
		| 'arrow-down'
		| 'star'
		| 'star-filled'
		| 'download'
		| 'plus'
		| 'refresh';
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
		command: 'M4 4h16v16H4zM8 8l3 4-3 4M13 16h3',
		info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM12 16v-4M12 8h.01',
		'arrow-up': 'M12 19V5M5 12l7-7 7 7',
		'arrow-down': 'M12 5v14M5 12l7 7 7-7',
		star: 'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z',
		'star-filled': 'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z',
		download: 'M12 3v12M7 10l5 5 5-5M5 20h14',
		plus: 'M12 5v14M5 12h14',
		refresh: 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6'
	};
</script>

<svg
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill={name === 'star-filled' ? 'currentColor' : 'none'}
	stroke="currentColor"
	stroke-width="1.7"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	focusable="false"><path d={paths[name]} /></svg
>
