<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { CONTENT_COLOR_WHITE } from '$lib/studio/content-colors';
	import {
		FONT_FAMILIES,
		FONT_WEIGHTS,
		SAFE_AREA_GUIDES,
		SHOW_FINISHING_PRESETS,
		createShowFinishingProfile,
		finishingOverlayText,
		fontCssFamily,
		normalizeFinishingProfile,
		keyframeAt,
		overlayAxisExplicit,
		clearExplicitPlacement,
		overlayOpacityAtTime,
		overlayPositionAtTime,
		placeDraggedOverlay,
		placeDraggedOverlayAxis,
		pointerFraction,
		resolveOverlayTiming,
		safeAreaGuide,
		safeAreaStyle,
		type AttributionFields,
		type AttributionLayout,
		type AttributionStylePreset,
		type FinishingOverlay,
		type FinishingOutputPreset,
		type FinishingProfile,
		type LogoOverlay,
		type ShowFinishingPresetId,
		type TextOverlay
	} from '$lib/finishing';

	interface LogoAsset {
		assetId: string;
		name: string;
		previewUrl?: string;
	}

	let {
		profile,
		durationSeconds,
		logoAssets = [],
		onchange
	}: {
		profile: FinishingProfile;
		durationSeconds: number;
		logoAssets?: LogoAsset[];
		onchange: (profile: FinishingProfile) => void;
	} = $props();

	let playhead = $state(0);
	let selectedPreset = $state<ShowFinishingPresetId>('music-video');
	let draggingId = $state<string | undefined>();
	let previewElement: HTMLDivElement | undefined;
	const normalized = $derived(normalizeFinishingProfile(profile));
	const guide = $derived(safeAreaGuide(normalized.safeArea));
	const previewAspect = $derived(
		normalized.output!.preset === 'vertical'
			? '9 / 16'
			: normalized.output!.preset === 'square'
				? '1 / 1'
				: '16 / 9'
	);

	function change(mutator: (next: FinishingProfile) => void): void {
		const next = normalizeFinishingProfile(
			JSON.parse(JSON.stringify(normalized)) as FinishingProfile
		);
		mutator(next);
		onchange(next);
	}

	function addText(): void {
		const overlay: TextOverlay = {
			kind: 'text',
			id: `text-${Date.now()}`,
			content: 'SHOWRUNNER CHANNEL',
			fontFamily: 'Inter',
			fontWeight: 700,
			fontSizePixels: 52,
			color: CONTENT_COLOR_WHITE,
			align: 'center',
			anchor: 'bottom-left',
			margin: 0.08,
			opacity: 1,
			timing: {
				startSeconds: 0,
				endSeconds: durationSeconds,
				fadeInSeconds: 0.25,
				fadeOutSeconds: 0.25
			}
		};
		change((next) => next.overlays.push(overlay));
	}

	function addAttribution(): void {
		const overlay: TextOverlay = {
			kind: 'text',
			id: `attribution-${Date.now()}`,
			role: 'attribution',
			content: '',
			attribution: {
				title: 'VIDEO TITLE',
				creator: 'Creator name',
				platform: 'IG',
				handles: '@socialmediahandle'
			},
			attributionLayout: 'stacked',
			stylePreset: 'black-panel',
			fontFamily: 'Inter',
			fontWeight: 700,
			fontSizePixels: 54,
			color: CONTENT_COLOR_WHITE,
			align: 'left',
			anchor: 'bottom-left',
			margin: 0.045,
			opacity: 1,
			timing: {
				startSeconds: 0,
				endSeconds: durationSeconds,
				fadeInSeconds: 0.5,
				fadeOutSeconds: 0.5
			}
		};
		change((next) => next.overlays.push(overlay));
	}

	function applyShowPreset(): void {
		onchange(
			createShowFinishingProfile({
				presetId: selectedPreset,
				durationSeconds,
				...(logoAssets[0]?.assetId ? { logoAssetId: logoAssets[0].assetId } : {})
			})
		);
	}

	function addLogo(asset: LogoAsset): void {
		const overlay: LogoOverlay = {
			kind: 'logo',
			id: `logo-${Date.now()}`,
			assetId: asset.assetId,
			width: 0.18,
			anchor: 'top-right',
			margin: 0.06,
			opacity: 1,
			timing: {
				startSeconds: 0,
				endSeconds: durationSeconds,
				fadeInSeconds: 0.2,
				fadeOutSeconds: 0.2
			}
		};
		change((next) => next.overlays.push(overlay));
	}

	function updateOverlay(id: string, update: (overlay: FinishingOverlay) => void): void {
		change((next) => {
			const overlay = next.overlays.find((item) => item.id === id);
			if (overlay) update(overlay);
		});
	}

	function removeOverlay(id: string): void {
		change((next) => (next.overlays = next.overlays.filter((overlay) => overlay.id !== id)));
	}

	function placeOverlay(id: string, x: number, y: number): void {
		updateOverlay(id, (overlay) => {
			const placed = placeDraggedOverlay(overlay, x, y, playhead);
			if ('keyframes' in placed) overlay.keyframes = placed.keyframes;
			else {
				overlay.x = placed.x;
				overlay.y = placed.y;
			}
		});
	}

	function placeOverlayAxis(id: string, axis: 'x' | 'y', value: number): void {
		updateOverlay(id, (overlay) => {
			const placed = placeDraggedOverlayAxis(overlay, axis, value, playhead);
			if ('keyframes' in placed) overlay.keyframes = placed.keyframes;
			else if ('x' in placed) overlay.x = placed.x;
			else overlay.y = placed.y;
		});
	}

	function dragOverlay(event: PointerEvent, id: string): void {
		if (!previewElement) return;
		event.preventDefault();
		draggingId = id;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		moveOverlay(event, id);
	}

	function moveOverlay(event: PointerEvent, id: string): void {
		if (draggingId !== id || !previewElement) return;
		const rect = previewElement.getBoundingClientRect();
		const x = pointerFraction(event.clientX, rect.left, rect.width);
		const y = pointerFraction(event.clientY, rect.top, rect.height);
		if (x === undefined || y === undefined) return;
		placeOverlay(id, x, y);
	}

	function nudgeOverlay(event: KeyboardEvent, id: string): void {
		const overlay = normalized.overlays.find((item) => item.id === id);
		if (!overlay) return;
		const step = event.shiftKey ? 0.05 : 0.01;
		const position = overlayPositionAtTime(overlay, playhead);
		let axis: 'x' | 'y';
		let value: number;
		if (event.key === 'ArrowLeft') {
			axis = 'x';
			value = position.x - step;
		} else if (event.key === 'ArrowRight') {
			axis = 'x';
			value = position.x + step;
		} else if (event.key === 'ArrowUp') {
			axis = 'y';
			value = position.y - step;
		} else if (event.key === 'ArrowDown') {
			axis = 'y';
			value = position.y + step;
		} else return;
		event.preventDefault();
		placeOverlayAxis(id, axis, Math.max(0, Math.min(1, value)));
	}

	function readNonNegative(value: string): number | undefined {
		if (value.trim() === '') return undefined;
		const parsed = Number(value);
		if (!Number.isFinite(parsed) || parsed < 0) return undefined;
		return parsed;
	}

	function readUnitPercent(value: string): number | undefined {
		const parsed = readNonNegative(value);
		if (parsed === undefined || parsed > 100) return undefined;
		return parsed / 100;
	}

	function addKeyframe(id: string): void {
		updateOverlay(id, (overlay) => {
			const position = overlayPositionAtTime(overlay, playhead);
			overlay.keyframes = keyframeAt(overlay.keyframes, position, playhead);
		});
	}

	function updateAttribution(id: string, field: keyof AttributionFields, value: string): void {
		updateOverlay(id, (overlay) => {
			if (overlay.kind !== 'text' || !overlay.attribution) return;
			overlay.attribution = { ...overlay.attribution, [field]: value };
		});
	}

	function setTimingMode(id: string, mode: 'start' | 'end'): void {
		updateOverlay(id, (overlay) => {
			const resolved = resolveOverlayTiming(overlay.timing, durationSeconds);
			overlay.timing =
				mode === 'end'
					? {
							startSeconds: 0,
							startFromEndSeconds: Math.max(0.1, durationSeconds - resolved.startSeconds),
							endBeforeEndSeconds: Math.max(
								0,
								durationSeconds - (resolved.endSeconds ?? durationSeconds)
							),
							fadeInSeconds: resolved.fadeInSeconds,
							fadeOutSeconds: resolved.fadeOutSeconds
						}
					: resolved;
		});
	}

	function overlayVisible(overlay: FinishingOverlay): boolean {
		const timing = resolveOverlayTiming(overlay.timing, durationSeconds);
		return playhead >= timing.startSeconds && playhead <= (timing.endSeconds ?? durationSeconds);
	}

	function timingLabel(overlay: FinishingOverlay): string {
		if (overlay.timing.startFromEndSeconds !== undefined)
			return `Final ${overlay.timing.startFromEndSeconds}s`;
		const timing = resolveOverlayTiming(overlay.timing, durationSeconds);
		return `${timing.startSeconds}s–${timing.endSeconds ?? durationSeconds}s`;
	}

	function overlayStyle(overlay: FinishingOverlay): string {
		const opacity = overlayOpacityAtTime(overlay, playhead, durationSeconds);
		const rotation = `rotate(${overlay.rotationDegrees ?? 0}deg)`;
		const position = overlayPositionAtTime(overlay, playhead);
		const translateX = overlayAxisExplicit(overlay, 'x')
			? '-50%'
			: overlay.anchor.includes('left')
				? '0%'
				: overlay.anchor.includes('right')
					? '-100%'
					: '-50%';
		const translateY = overlayAxisExplicit(overlay, 'y')
			? '-50%'
			: overlay.anchor.includes('top')
				? '0%'
				: overlay.anchor.includes('bottom')
					? '-100%'
					: '-50%';
		return `left:${position.x * 100}%;top:${position.y * 100}%;opacity:${opacity};transform:translate(${translateX},${translateY}) ${rotation}`;
	}

	function logoPreview(assetId: string): string | undefined {
		return logoAssets.find((asset) => asset.assetId === assetId)?.previewUrl;
	}
</script>

<section class="finishing-workspace" aria-labelledby="finishing-title">
	<div class="finishing-heading">
		<div>
			<span>FINISHING</span>
			<h2 id="finishing-title">Overlay &amp; delivery treatment</h2>
			<p>Place approved artwork and type, then lock the delivery treatment.</p>
		</div>
		<strong>{normalized.overlays.length} layer{normalized.overlays.length === 1 ? '' : 's'}</strong>
	</div>

	<div class="finishing-grid">
		<div class="preview-column">
			<div class="finishing-preview" style:aspect-ratio={previewAspect} bind:this={previewElement}>
				<div class="preview-signal" aria-hidden="true"></div>
				{#if normalized.safeArea !== 'none'}
					<div
						class="safe-area"
						style={safeAreaStyle(guide)}
						role="img"
						aria-label={guide.label}
					></div>
				{/if}
				{#each normalized.overlays as overlay (overlay.id)}
					{#if overlayVisible(overlay)}
						<button
							type="button"
							class:logo={overlay.kind === 'logo'}
							class:panel={overlay.kind === 'text' && overlay.stylePreset === 'black-panel'}
							class:lower-edge={overlay.kind === 'text' && overlay.stylePreset === 'lower-edge'}
							class:dragging={draggingId === overlay.id}
							class="overlay"
							data-testid="draggable-overlay-{overlay.id}"
							aria-label="Move overlay"
							style={overlayStyle(overlay)}
							onpointerdown={(event) => dragOverlay(event, overlay.id)}
							onpointermove={(event) => moveOverlay(event, overlay.id)}
							onpointerup={() => (draggingId = undefined)}
							onpointercancel={() => (draggingId = undefined)}
							onkeydown={(event) => nudgeOverlay(event, overlay.id)}
						>
							{#if overlay.kind === 'text'}
								<span
									style={`font-family:${fontCssFamily(overlay.fontFamily)};font-size:${Math.max(11, overlay.fontSizePixels / 3)}px;color:${overlay.color};font-weight:${overlay.fontWeight};font-style:${overlay.italic ? 'italic' : 'normal'};text-align:${overlay.align}`}
									>{finishingOverlayText(overlay)}</span
								>
							{:else if logoPreview(overlay.assetId)}
								<img
									src={logoPreview(overlay.assetId)}
									alt=""
									style={`width:${Math.max(48, overlay.width * 520)}px`}
								/>
							{:else}
								<span class="logo-chip">LOGO · {overlay.assetId}</span>
							{/if}
						</button>
					{/if}
				{/each}
				<div class="preview-caption">
					<span>{guide.label}</span><span>{playhead.toFixed(1)}s / {durationSeconds}s</span>
				</div>
			</div>
			<label class="timeline">
				<span>Playhead</span>
				<input type="range" min="0" max={durationSeconds} step="0.1" bind:value={playhead} />
			</label>
			<p class="guide-note">{guide.note}</p>
		</div>

		<div class="finishing-controls">
			<div class="control-row">
				<label
					>Delivery frame
					<select
						value={normalized.output!.preset}
						onchange={(event) =>
							change(
								(next) => (next.output!.preset = event.currentTarget.value as FinishingOutputPreset)
							)}
					>
						<option value="source">Keep source</option><option value="landscape">1920 × 1080</option
						><option value="vertical">1080 × 1920</option><option value="square">1080 × 1080</option
						>
					</select>
				</label>
				<label
					>Safe-area guide
					<select
						value={normalized.safeArea}
						onchange={(event) =>
							change(
								(next) =>
									(next.safeArea = event.currentTarget.value as FinishingProfile['safeArea'])
							)}
					>
						{#each SAFE_AREA_GUIDES as option (option.id)}<option value={option.id}
								>{option.label}</option
							>{/each}
					</select>
				</label>
			</div>

			<div class="preset-row">
				<label
					>Show preset
					<select
						value={selectedPreset}
						onchange={(event) =>
							(selectedPreset = event.currentTarget.value as ShowFinishingPresetId)}
					>
						{#each SHOW_FINISHING_PRESETS as preset (preset.id)}
							<option value={preset.id}>{preset.name}</option>
						{/each}
					</select>
				</label>
				<button type="button" onclick={applyShowPreset}>Apply preset</button>
				<p>{SHOW_FINISHING_PRESETS.find((preset) => preset.id === selectedPreset)?.description}</p>
			</div>

			<div class="action-row">
				<button type="button" onclick={addText}>+ Text layer</button>
				<button type="button" onclick={addAttribution}>+ Attribution</button>
				{#each logoAssets as asset (asset.assetId)}<button
						type="button"
						onclick={() => addLogo(asset)}>+ {asset.name}</button
					>{/each}
			</div>

			<div class="layers">
				{#each normalized.overlays as overlay (overlay.id)}
					<details>
						<summary
							><strong
								>{overlay.kind === 'text'
									? finishingOverlayText(overlay) || 'Text'
									: 'Logo'}</strong
							><span>{timingLabel(overlay)}</span></summary
						>
						<div class="layer-fields">
							{#if overlay.kind === 'text'}
								{#if overlay.role === 'attribution' && overlay.attribution}
									<label
										>Attribution style<select
											value={overlay.stylePreset ?? 'clean'}
											onchange={(event) =>
												updateOverlay(overlay.id, (item) => {
													if (item.kind === 'text')
														item.stylePreset = event.currentTarget.value as AttributionStylePreset;
												})}
											><option value="clean">Clean</option><option value="black-panel"
												>Black panel</option
											><option value="lower-edge">Lower edge</option></select
										></label
									>
									<label
										>Layout<select
											value={overlay.attributionLayout ?? 'stacked'}
											onchange={(event) =>
												updateOverlay(overlay.id, (item) => {
													if (item.kind === 'text')
														item.attributionLayout = event.currentTarget.value as AttributionLayout;
												})}
											><option value="stacked">Stacked</option><option value="inline">Inline</option
											><option value="handle-only">Handle only</option><option value="title-card"
												>Title card</option
											></select
										></label
									>
									<label class="wide"
										>Video title<input
											value={overlay.attribution.title}
											oninput={(event) =>
												updateAttribution(overlay.id, 'title', event.currentTarget.value)}
										/></label
									>
									<label
										>Creator<input
											value={overlay.attribution.creator}
											oninput={(event) =>
												updateAttribution(overlay.id, 'creator', event.currentTarget.value)}
										/></label
									>
									<label
										>Platform<input
											value={overlay.attribution.platform}
											oninput={(event) =>
												updateAttribution(overlay.id, 'platform', event.currentTarget.value)}
										/></label
									>
									<label class="wide"
										>Handles<input
											value={overlay.attribution.handles}
											oninput={(event) =>
												updateAttribution(overlay.id, 'handles', event.currentTarget.value)}
										/></label
									>
								{:else}
									<label class="wide"
										>Text<input
											value={overlay.content}
											oninput={(event) =>
												updateOverlay(overlay.id, (item) => {
													if (item.kind === 'text') item.content = event.currentTarget.value;
												})}
										/></label
									>
								{/if}
								<label
									>Size<input
										type="number"
										min="8"
										max="300"
										value={overlay.fontSizePixels}
										oninput={(event) =>
											updateOverlay(overlay.id, (item) => {
												if (item.kind === 'text')
													item.fontSizePixels = Number(event.currentTarget.value);
											})}
									/></label
								>
								<label
									>Color<input
										type="color"
										value={overlay.color}
										oninput={(event) =>
											updateOverlay(overlay.id, (item) => {
												if (item.kind === 'text') item.color = event.currentTarget.value;
											})}
									/></label
								>
								<label
									>Font<select
										value={overlay.fontFamily}
										onchange={(event) =>
											updateOverlay(overlay.id, (item) => {
												if (item.kind === 'text') item.fontFamily = event.currentTarget.value;
											})}
									>
										{#each FONT_FAMILIES as font (font.id)}
											<option value={font.label}>{font.label}</option>
										{/each}
									</select></label
								>
								<label
									>Weight<select
										value={overlay.fontWeight}
										onchange={(event) =>
											updateOverlay(overlay.id, (item) => {
												if (item.kind === 'text')
													item.fontWeight = Number(event.currentTarget.value) as 400 | 700;
											})}
									>
										{#each FONT_WEIGHTS as weight (weight.value)}
											<option value={weight.value}>{weight.label}</option>
										{/each}
									</select></label
								>
								<label
									>Italic<input
										type="checkbox"
										checked={overlay.italic ?? false}
										onchange={(event) =>
											updateOverlay(overlay.id, (item) => {
												if (item.kind === 'text') item.italic = event.currentTarget.checked;
											})}
									/></label
								>
							{/if}
							<label
								>Position<select
									value={overlay.anchor}
									onchange={(event) =>
										updateOverlay(overlay.id, (item) => {
											item.anchor = event.currentTarget.value as FinishingOverlay['anchor'];
											clearExplicitPlacement(item);
										})}
									><option value="top-left">Top left</option><option value="top-right"
										>Top right</option
									><option value="center">Center</option><option value="bottom-left"
										>Bottom left</option
									><option value="bottom-right">Bottom right</option></select
								></label
							>
							<label
								>X %<input
									data-testid="overlay-x-{overlay.id}"
									type="number"
									min="0"
									max="100"
									step="1"
									value={Math.round(overlayPositionAtTime(overlay, playhead).x * 100)}
									oninput={(event) => {
										const x = readUnitPercent(event.currentTarget.value);
										if (x === undefined) return;
										placeOverlayAxis(overlay.id, 'x', x);
									}}
								/></label
							>
							<label
								>Y %<input
									data-testid="overlay-y-{overlay.id}"
									type="number"
									min="0"
									max="100"
									step="1"
									value={Math.round(overlayPositionAtTime(overlay, playhead).y * 100)}
									oninput={(event) => {
										const y = readUnitPercent(event.currentTarget.value);
										if (y === undefined) return;
										placeOverlayAxis(overlay.id, 'y', y);
									}}
								/></label
							>
							<label
								>Fade in<input
									data-testid="overlay-fade-in-{overlay.id}"
									type="number"
									min="0"
									step="0.1"
									value={overlay.timing.fadeInSeconds}
									oninput={(event) => {
										const fadeInSeconds = readNonNegative(event.currentTarget.value);
										if (fadeInSeconds === undefined) return;
										updateOverlay(overlay.id, (item) => {
											item.timing.fadeInSeconds = fadeInSeconds;
										});
									}}
								/></label
							>
							<label
								>Fade out<input
									data-testid="overlay-fade-out-{overlay.id}"
									type="number"
									min="0"
									step="0.1"
									value={overlay.timing.fadeOutSeconds}
									oninput={(event) => {
										const fadeOutSeconds = readNonNegative(event.currentTarget.value);
										if (fadeOutSeconds === undefined) return;
										updateOverlay(overlay.id, (item) => {
											item.timing.fadeOutSeconds = fadeOutSeconds;
										});
									}}
								/></label
							>
							<label
								>Opacity<input
									type="range"
									min="0"
									max="1"
									step="0.05"
									value={overlay.opacity}
									oninput={(event) =>
										updateOverlay(
											overlay.id,
											(item) => (item.opacity = Number(event.currentTarget.value))
										)}
								/></label
							>
							<label
								>Timing from<select
									value={overlay.timing.startFromEndSeconds === undefined ? 'start' : 'end'}
									onchange={(event) =>
										setTimingMode(overlay.id, event.currentTarget.value as 'start' | 'end')}
									><option value="start">Start of video</option><option value="end"
										>End of video</option
									></select
								></label
							>
							{#if overlay.timing.startFromEndSeconds !== undefined}
								<label
									>Starts before end<input
										type="number"
										min="0.1"
										step="0.1"
										value={overlay.timing.startFromEndSeconds}
										oninput={(event) =>
											updateOverlay(
												overlay.id,
												(item) =>
													(item.timing.startFromEndSeconds = Number(event.currentTarget.value))
											)}
									/></label
								>
								<label
									>Ends before end<input
										type="number"
										min="0"
										step="0.1"
										value={overlay.timing.endBeforeEndSeconds ?? 0}
										oninput={(event) =>
											updateOverlay(overlay.id, (item) => {
												item.timing.endBeforeEndSeconds = Number(event.currentTarget.value);
												delete item.timing.endSeconds;
											})}
									/></label
								>
							{:else}
								<label
									>Start<input
										type="number"
										min="0"
										max={durationSeconds}
										step="0.1"
										value={overlay.timing.startSeconds}
										oninput={(event) =>
											updateOverlay(
												overlay.id,
												(item) => (item.timing.startSeconds = Number(event.currentTarget.value))
											)}
									/></label
								>
								<label
									>End<input
										type="number"
										min="0"
										max={durationSeconds}
										step="0.1"
										value={overlay.timing.endSeconds ?? durationSeconds}
										oninput={(event) =>
											updateOverlay(
												overlay.id,
												(item) => (item.timing.endSeconds = Number(event.currentTarget.value))
											)}
									/></label
								>
							{/if}
						</div>
						<div class="layer-actions">
							<button type="button" onclick={() => addKeyframe(overlay.id)}
								>Keyframe at {playhead.toFixed(1)}s</button
							><span>{overlay.keyframes?.length ?? 0} keyframes</span><button
								type="button"
								onclick={() => removeOverlay(overlay.id)}>Remove</button
							>
						</div>
					</details>
				{/each}
			</div>

			<details class="delivery-controls">
				<summary>Delivery treatment</summary>
				<div class="control-row">
					<label
						>Brightness<input
							type="range"
							min="-1"
							max="1"
							step="0.05"
							value={normalized.video.brightness}
							oninput={(event) =>
								change((next) => (next.video.brightness = Number(event.currentTarget.value)))}
						/></label
					>
					<label
						>Contrast<input
							type="range"
							min="0"
							max="3"
							step="0.05"
							value={normalized.video.contrast}
							oninput={(event) =>
								change((next) => (next.video.contrast = Number(event.currentTarget.value)))}
						/></label
					>
					<label
						>Saturation<input
							type="range"
							min="0"
							max="3"
							step="0.05"
							value={normalized.video.saturation}
							oninput={(event) =>
								change((next) => (next.video.saturation = Number(event.currentTarget.value)))}
						/></label
					>
					<label
						>Frame fit<select
							value={normalized.output!.fit}
							onchange={(event) =>
								change((next) => (next.output!.fit = event.currentTarget.value as 'pad' | 'blur'))}
							><option value="pad">Pad</option><option value="blur">Blur fill</option></select
						></label
					>
				</div>
				<label class="check"
					><input
						type="checkbox"
						checked={normalized.output!.normalizeAudio}
						onchange={(event) =>
							change((next) => (next.output!.normalizeAudio = event.currentTarget.checked))}
					/> Normalize delivery audio</label
				>
				<label class="check"
					><input
						type="checkbox"
						checked={normalized.output!.autoCaptions}
						onchange={(event) =>
							change((next) => (next.output!.autoCaptions = event.currentTarget.checked))}
					/> Generate and burn captions</label
				>
				{#if normalized.output!.autoCaptions}
					<label
						>Caption model<select
							value={normalized.output!.captionsModel}
							onchange={(event) =>
								change(
									(next) =>
										(next.output!.captionsModel = event.currentTarget.value as 'base' | 'small')
								)}
							><option value="base">Base — faster</option><option value="small"
								>Small — higher quality</option
							></select
						></label
					>
				{/if}
				<label class="check"
					><input
						type="checkbox"
						checked={normalized.video.grayscale}
						onchange={(event) =>
							change((next) => (next.video.grayscale = event.currentTarget.checked))}
					/> Grayscale treatment</label
				>
			</details>

			<p class="capability-note">
				Release candidate renderer: supervised native sidecar. Caption jobs refuse before rendering
				unless the selected Whisper model is configured locally.
			</p>
		</div>
	</div>
</section>

<style>
	.finishing-workspace {
		container-type: inline-size;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-2xl);
		padding: 1.15rem;
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		margin: 0;
	}
	.finishing-heading,
	.control-row,
	.action-row,
	.layer-actions {
		display: flex;
		gap: 0.75rem;
		justify-content: space-between;
		align-items: center;
	}
	.finishing-heading span {
		color: var(--color-brand-accent);
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-wide);
	}
	.finishing-heading h2 {
		margin: 0.2rem 0;
		font-size: var(--text-lg);
	}
	.finishing-heading p,
	.guide-note,
	.capability-note {
		margin: 0;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}
	.finishing-grid {
		display: grid;
		grid-template-columns: minmax(260px, 0.9fr) minmax(320px, 1.1fr);
		gap: 1rem;
		margin-top: 1rem;
	}
	.finishing-preview {
		position: relative;
		overflow: hidden;
		border-radius: var(--radius-xl);
		background: radial-gradient(
			circle at 50% 45%,
			var(--color-brand-primary) 0,
			var(--color-surface-sunken) 40%,
			var(--color-surface-bg) 75%
		);
		max-height: 430px;
		margin-inline: auto;
		width: 100%;
	}
	.preview-signal {
		position: absolute;
		inset: 18%;
		border: 1px solid var(--color-border-tint-violet);
		border-radius: var(--radius-full);
		box-shadow: var(--shadow-glow-violet);
	}
	.safe-area {
		position: absolute;
		border: 1px dashed var(--color-status-warn);
		pointer-events: none;
	}
	.overlay {
		position: absolute;
		max-width: 82%;
		z-index: 2;
		white-space: pre-wrap;
		cursor: grab;
		touch-action: none;
		border: 0;
		padding: 0;
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: inherit;
	}
	.overlay.dragging {
		z-index: 3;
		cursor: grabbing;
	}
	.overlay.panel {
		padding: 0.5rem 0.65rem;
		border-radius: var(--radius-md);
		background: var(--color-overlay-scrim-strong);
	}
	.overlay.lower-edge {
		padding: 0.25rem 0.45rem;
		background: var(--color-overlay-scrim-soft);
	}
	.overlay img {
		display: block;
		max-width: 100%;
		max-height: 100px;
		object-fit: contain;
	}
	.logo-chip {
		display: inline-block;
		padding: 0.45rem 0.6rem;
		border: 1px solid var(--color-border-glass-strong);
		border-radius: var(--radius-md);
		font-size: var(--text-2xs);
		background: var(--color-overlay-scrim-soft);
	}
	.preview-caption {
		position: absolute;
		inset: auto 0.65rem 0.5rem;
		display: flex;
		justify-content: space-between;
		color: var(--color-text-secondary);
		font-size: var(--text-2xs);
		letter-spacing: var(--tracking-wide);
	}
	.timeline {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: center;
		gap: 0.7rem;
		margin-top: 0.65rem;
		font-size: var(--text-xs);
	}
	.timeline input {
		width: 100%;
	}
	.guide-note {
		margin-top: 0.35rem;
	}
	.finishing-controls {
		display: grid;
		gap: 0.8rem;
		align-content: start;
	}
	.control-row {
		align-items: end;
		flex-wrap: wrap;
	}
	.control-row label,
	.layer-fields label {
		display: grid;
		gap: 0.3rem;
		flex: 1;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
		min-width: 120px;
	}
	select,
	input[type='number'],
	.layer-fields input:not([type='range']):not([type='checkbox']):not([type='color']) {
		width: 100%;
		box-sizing: border-box;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		color: var(--color-text-primary);
		padding: 0.55rem;
	}
	.layer-fields input[type='color'] {
		width: 44px;
		height: 32px;
		padding: 2px;
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-sm);
		background: var(--color-surface-card);
		cursor: pointer;
	}
	.layer-fields input[type='checkbox'] {
		width: auto;
		padding: 0;
		margin: 0;
	}
	button {
		border: 1px solid var(--color-border-tint-violet);
		border-radius: var(--radius-md);
		padding: 0.5rem 0.75rem;
		background: var(--color-surface-tint-violet);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		cursor: pointer;
		transition:
			border-color var(--duration-fast) var(--ease-standard),
			background var(--duration-fast) var(--ease-standard);
	}
	button:hover {
		border-color: var(--color-brand-accent);
		background: var(--color-surface-overlay);
	}
	.action-row {
		justify-content: flex-start;
		flex-wrap: wrap;
	}
	.preset-row {
		display: grid;
		grid-template-columns: minmax(180px, 1fr) auto;
		gap: 0.55rem 0.75rem;
		align-items: end;
		padding: 0.75rem;
		border: 1px solid var(--color-border-tint-violet);
		border-radius: var(--radius-lg);
		background: var(--color-surface-tint-violet-subtle);
	}
	.preset-row label {
		display: grid;
		gap: 0.3rem;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}
	.preset-row p {
		grid-column: 1 / -1;
		margin: 0;
		color: var(--color-text-muted);
		font-size: var(--text-xs);
	}
	.layers {
		display: grid;
		gap: 0.55rem;
	}
	.layers details,
	.delivery-controls {
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		padding: 0.65rem;
		background: var(--color-surface-tint-subtle);
	}
	summary {
		cursor: pointer;
	}
	.layers summary {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
	}
	.layers summary span {
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
	}
	.layer-fields {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 0.6rem;
		margin-top: 0.7rem;
	}
	.layer-fields .wide {
		grid-column: 1 / -1;
	}
	.layer-actions {
		margin-top: 0.65rem;
		font-size: var(--text-2xs);
		color: var(--color-text-muted);
	}
	.layer-actions button:last-child {
		color: var(--color-status-danger);
	}
	.delivery-controls summary {
		font-weight: var(--weight-bold);
		margin-bottom: 0.7rem;
	}
	.check {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		margin-top: 0.55rem;
		color: var(--color-text-secondary);
		font-size: var(--text-xs);
	}
	@container (max-width: 660px) {
		.finishing-grid {
			grid-template-columns: 1fr;
		}
		.finishing-preview {
			max-width: 520px;
		}
	}
</style>
