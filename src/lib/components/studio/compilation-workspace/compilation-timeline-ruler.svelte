<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
<script lang="ts">
	import TimelineRulerHeader from '../../shared/TimelineRulerHeader.svelte';

	/** The compilation ruler — the shared ruler header aligned to the track gutter. */
	interface Props {
		currentTime: number;
		totalDuration: number;
		fps?: number;
		onSeek: (seconds: number) => void;
		formatTime: (seconds: number) => string;
	}

	let { currentTime = $bindable(), totalDuration, fps = 30, onSeek, formatTime }: Props = $props();

	function seek(seconds: number): void {
		currentTime = Math.max(0, Math.min(totalDuration, seconds));
		onSeek(currentTime);
	}
</script>

<TimelineRulerHeader
	currentTime={currentTime}
	duration={totalDuration}
	{fps}
	{formatTime}
	onSeek={seek}
	label="Timeline scrubber"
	offsetLeft="var(--compilation-track-header-width, 170px)"
	playheadExtent={234}
	stepSeconds={1}
	shiftStepSeconds={5}
/>
