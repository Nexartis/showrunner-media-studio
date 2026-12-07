<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import TimelineRulerHeader from '../shared/TimelineRulerHeader.svelte';

	/** The DJ Sets ruler — the shared ruler header, no local duplicate. */
	interface Props {
		currentTime: number;
		duration: number;
		fps?: number;
		formatTime?: (seconds: number) => string;
		onSeek: (seconds: number) => void;
	}

	let { currentTime, duration, fps = 30, formatTime, onSeek }: Props = $props();
</script>

<TimelineRulerHeader
	currentTime={currentTime}
	duration={duration}
	{fps}
	{formatTime}
	{onSeek}
	label="Timeline scrubber"
/>
