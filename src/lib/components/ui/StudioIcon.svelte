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
		| 'refresh'
		| 'inbox'
		| 'tag'
		| 'library'
		| 'layers'
		| 'send'
		| 'sliders'
		| 'search'
		| 'pin'
		| 'pin-off'
		| 'activity'
		| 'link'
		| 'film'
		| 'sparkles'
		| 'zap'
		| 'radio'
		| 'scale'
		| 'users'
		| 'file-text'
		| 'video'
		| 'check'
		| 'target'
		| 'globe'
		| 'chevron-down'
		| 'panel-left'
		| 'more'
		| 'list'
		| 'columns'
		| 'minus';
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
		refresh: 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6',
		inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
		tag: 'M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82zM7 7h.01',
		library: 'M4 19.5V5a2 2 0 0 1 2-2h4v16.5M10 3h4v16.5M14 5l6 2v12.5l-6-2',
		layers: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
		send: 'M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z',
		sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
		search: 'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM21 21l-4.35-4.35',
		pin: 'M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1h1V3H7v2h1a1 1 0 0 1 1 1z',
		'pin-off': 'M2 2l20 20M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h11M15 9.34V6a1 1 0 0 1 1-1h1V3H9',
		activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
		link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
		film: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM7 4v16M17 4v16M2 12h20M2 8h5M2 16h5M17 8h5M17 16h5',
		sparkles: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM19 3v4M21 5h-4M5 17v4M7 19H3',
		zap: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z',
		radio: 'M4.93 19.07a10 10 0 0 1 0-14.14M19.07 4.93a10 10 0 0 1 0 14.14M7.76 16.24a6 6 0 0 1 0-8.48M16.24 7.76a6 6 0 0 1 0 8.48M12 12h.01',
		scale: 'M12 3v18M5 7h14M5 7l-2 7h6l-2-7zM19 7l-2 7h6l-2-7zM8 21h8',
		users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
		'file-text': 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8',
		video: 'M23 7l-7 5 7 5V7zM3 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
		check: 'M20 6L9 17l-5-5',
		target: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
		globe: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
		'chevron-down': 'M6 9l6 6 6-6',
		'panel-left': 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM9 3v18',
		more: 'M5 12h.01M12 12h.01M19 12h.01',
		list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
		columns: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zM9 3v18M15 3v18',
		minus: 'M5 12h14'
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
