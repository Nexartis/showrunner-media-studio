<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';

	export interface BrandingFontItem {
		id: string;
		name: string;
		fileName: string;
		format: 'ttf' | 'otf';
		source: 'custom' | 'bundled';
		sizeBytes: number;
		sha256: string;
		url: string;
	}

	interface Props {
		sampleTitle?: string;
		sampleArtist?: string;
		sampleHandle?: string;
		compact?: boolean;
		onFontChanged?: (font: { id: string | null; name: string | null }) => void;
		onRerenderCurrent?: (() => void) | null;
		rerendering?: boolean;
	}

	let {
		sampleTitle = 'Solo Vibe',
		sampleArtist = 'A Dark Orchestra',
		sampleHandle = 'X: @juschadneo',
		compact = false,
		onFontChanged,
		onRerenderCurrent = null,
		rerendering = false
	}: Props = $props();

	let fonts = $state<BrandingFontItem[]>([]);
	let activeFontId = $state<string | null>(null);
	let loading = $state(true);
	let busy = $state(false);
	let dragOver = $state(false);
	let notice = $state('');
	let errorMsg = $state('');
	let loadedFamilies = $state<Record<string, string>>({});
	let fileInputEl = $state<HTMLInputElement | null>(null);

	const customFonts = $derived(fonts.filter((f) => f.source === 'custom'));
	const bundledFonts = $derived(fonts.filter((f) => f.source === 'bundled'));

	function familyKeyFor(font: BrandingFontItem): string {
		return `sr-font-${font.sha256.slice(0, 12)}`;
	}

	async function loadFontFaces(list: BrandingFontItem[]): Promise<void> {
		if (typeof window === 'undefined' || typeof FontFace === 'undefined') return;
		for (const font of list) {
			const family = familyKeyFor(font);
			if (loadedFamilies[font.id]) continue;
			try {
				const face = new FontFace(family, `url("${font.url}")`);
				const loaded = await face.load();
				document.fonts.add(loaded);
				loadedFamilies = { ...loadedFamilies, [font.id]: family };
			} catch {
				// Keep system fallback if a font fails browser decode
			}
		}
	}

	async function fetchFonts(): Promise<void> {
		loading = true;
		errorMsg = '';
		try {
			const res = await fetch('/api/local/branding/fonts', {
				headers: { accept: 'application/json' }
			});
			const data = (await res.json()) as {
				ok?: boolean;
				activeFontId?: string | null;
				activeFontName?: string | null;
				fonts?: BrandingFontItem[];
				message?: string;
			};
			if (!res.ok || !data.ok) {
				throw new Error(data.message ?? 'Could not load font library.');
			}
			fonts = Array.isArray(data.fonts) ? data.fonts : [];
			activeFontId = data.activeFontId ?? null;
			onFontChanged?.({ id: activeFontId, name: data.activeFontName ?? null });
			void loadFontFaces(fonts);
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : 'Could not load font library.';
		} finally {
			loading = false;
		}
	}

	async function uploadFiles(fileList: FileList | File[]): Promise<void> {
		const files = Array.from(fileList);
		if (files.length === 0) return;
		busy = true;
		errorMsg = '';
		notice = '';
		try {
			const form = new FormData();
			for (const file of files) {
				form.append('files', file);
			}
			const res = await fetch('/api/local/branding/fonts', {
				method: 'POST',
				body: form
			});
			const data = (await res.json()) as {
				ok?: boolean;
				activeFontId?: string | null;
				activeFontName?: string | null;
				fonts?: BrandingFontItem[];
				installed?: BrandingFontItem[];
				skipped?: string[];
				message?: string;
			};
			if (Array.isArray(data.fonts)) {
				fonts = data.fonts;
				void loadFontFaces(fonts);
			}
			if (data.activeFontId !== undefined) {
				activeFontId = data.activeFontId;
				onFontChanged?.({ id: activeFontId, name: data.activeFontName ?? null });
			}
			if (!res.ok || !data.ok) {
				errorMsg = data.message ?? 'Could not install dropped font file.';
			} else {
				const count = data.installed?.length ?? 0;
				const firstName = data.installed?.[0]?.name ?? 'Custom font';
				notice =
					count === 1
						? `Installed "${firstName}" and set it active for broadcast overlays.`
						: `Installed ${count} fonts — "${firstName}" is now active.`;
				if (data.skipped && data.skipped.length > 0) {
					notice += ` (${data.skipped.length} skipped)`;
				}
			}
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : 'Font upload failed.';
		} finally {
			busy = false;
			if (fileInputEl) fileInputEl.value = '';
		}
	}

	async function selectFont(font: BrandingFontItem): Promise<void> {
		if (busy || font.id === activeFontId) return;
		busy = true;
		errorMsg = '';
		notice = '';
		try {
			const res = await fetch('/api/local/branding/fonts', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'select', fontId: font.id })
			});
			const data = (await res.json()) as {
				ok?: boolean;
				activeFontId?: string | null;
				activeFontName?: string | null;
				message?: string;
			};
			if (!res.ok || !data.ok) {
				throw new Error(data.message ?? 'Could not select font.');
			}
			activeFontId = data.activeFontId ?? font.id;
			onFontChanged?.({ id: activeFontId, name: data.activeFontName ?? font.name });
			notice = `Active broadcast font set to "${font.name}". Re-render a clip to burn it in.`;
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : 'Could not select font.';
		} finally {
			busy = false;
		}
	}

	async function removeFont(font: BrandingFontItem, event: MouseEvent): Promise<void> {
		event.stopPropagation();
		if (busy || font.source !== 'custom') return;
		busy = true;
		errorMsg = '';
		notice = '';
		try {
			const res = await fetch('/api/local/branding/fonts', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'delete', fontId: font.id })
			});
			const data = (await res.json()) as {
				ok?: boolean;
				activeFontId?: string | null;
				activeFontName?: string | null;
				fonts?: BrandingFontItem[];
				message?: string;
			};
			if (!res.ok || !data.ok) {
				throw new Error(data.message ?? 'Could not delete font.');
			}
			fonts = Array.isArray(data.fonts) ? data.fonts : fonts.filter((f) => f.id !== font.id);
			activeFontId = data.activeFontId ?? null;
			onFontChanged?.({ id: activeFontId, name: data.activeFontName ?? null });
			notice = `Removed "${font.name}".`;
		} catch (err) {
			errorMsg = err instanceof Error ? err.message : 'Could not delete font.';
		} finally {
			busy = false;
		}
	}

	async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
		const items = Array.from(dataTransfer.items ?? []);
		const entries = items
			.map(
				(item) =>
					(
						item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }
					).webkitGetAsEntry?.() ?? null
			)
			.filter((entry): entry is FileSystemEntry => entry !== null);

		if (entries.length === 0) {
			return Array.from(dataTransfer.files ?? []);
		}

		const out: File[] = [];
		const readEntry = async (entry: FileSystemEntry): Promise<void> => {
			if (entry.isFile) {
				const file = await new Promise<File | null>((resolveFile) => {
					(entry as FileSystemFileEntry).file(
						(f) => resolveFile(f),
						() => resolveFile(null)
					);
				});
				if (file && /\.(?:ttf|otf|zip)$/iu.test(file.name)) {
					out.push(file);
				}
				return;
			}
			if (entry.isDirectory) {
				const reader = (entry as FileSystemDirectoryEntry).createReader();
				const readBatch = (): Promise<FileSystemEntry[]> =>
					new Promise((resolveBatch) => {
						reader.readEntries(
							(batch) => resolveBatch(batch),
							() => resolveBatch([])
						);
					});
				let batch = await readBatch();
				while (batch.length > 0) {
					for (const child of batch) {
						await readEntry(child);
					}
					batch = await readBatch();
				}
			}
		};

		for (const entry of entries) {
			await readEntry(entry);
		}
		return out.length > 0 ? out : Array.from(dataTransfer.files ?? []);
	}

	async function handleDrop(event: DragEvent): Promise<void> {
		event.preventDefault();
		dragOver = false;
		if (!event.dataTransfer) return;
		const files = await collectDroppedFiles(event.dataTransfer);
		if (files.length > 0) {
			void uploadFiles(files);
		} else {
			errorMsg = 'No .ttf, .otf, or .zip font files found in the dropped item.';
		}
	}

	onMount(() => {
		void fetchFonts();
	});
</script>

<div class="font-library" class:compact>
	<div
		class="font-dropzone"
		class:drag-over={dragOver}
		class:busy
		role="region"
		aria-label="Drop custom font files here"
		ondragover={(e) => {
			e.preventDefault();
			dragOver = true;
		}}
		ondragleave={() => {
			dragOver = false;
		}}
		ondrop={handleDrop}
	>
		<input
			bind:this={fileInputEl}
			type="file"
			class="sr-only"
			accept=".ttf,.otf,.zip"
			multiple
			onchange={(e) => {
				if (e.currentTarget.files) void uploadFiles(e.currentTarget.files);
			}}
		/>
		<div class="dropzone-copy">
			<strong>{busy ? 'Installing fonts…' : 'Drop a Fonts folder, .ttf, .otf, or .zip here'}</strong
			>
			<span>
				Drag your whole <code>Fonts</code> folder, individual <code>.ttf</code>/<code>.otf</code>
				files, or a <code>.zip</code> pack straight in.
			</span>
		</div>
		<div class="dropzone-actions">
			<button
				type="button"
				class="btn-upload-font"
				disabled={busy}
				onclick={() => fileInputEl?.click()}
			>
				Browse files
			</button>
			{#if onRerenderCurrent}
				<button
					type="button"
					class="btn-rerender-font"
					disabled={busy || rerendering}
					onclick={onRerenderCurrent}
				>
					{rerendering ? 'Rendering…' : 'Re-render clip with font'}
				</button>
			{/if}
		</div>
	</div>

	{#if errorMsg}
		<div class="font-banner error" role="alert">{errorMsg}</div>
	{:else if notice}
		<div class="font-banner ok" role="status">{notice}</div>
	{/if}

	{#if loading}
		<p class="font-empty">Loading broadcast fonts…</p>
	{:else}
		{#if customFonts.length > 0}
			<div class="font-group">
				<div class="font-group-head">
					<span>Your Custom Fonts ({customFonts.length})</span>
				</div>
				<div class="font-grid">
					{#each customFonts as font (font.id)}
						{@const isActive = font.id === activeFontId}
						{@const family = loadedFamilies[font.id]}
						<div
							class="font-card"
							class:active={isActive}
							role="button"
							tabindex="0"
							aria-pressed={isActive}
							onclick={() => void selectFont(font)}
							onkeydown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									void selectFont(font);
								}
							}}
						>
							<div class="font-card-head">
								<span class="font-name">{font.name}</span>
								<div class="font-card-badges">
									<span class="font-ext">{font.format.toUpperCase()}</span>
									{#if isActive}
										<span class="font-active-pill">Active</span>
									{/if}
									<button
										type="button"
										class="font-delete-btn"
										title={`Remove ${font.name}`}
										aria-label={`Remove ${font.name}`}
										onclick={(e) => void removeFont(font, e)}
									>
										✕
									</button>
								</div>
							</div>
							<div
								class="font-specimen"
								style:font-family={family ? `"${family}", sans-serif` : undefined}
							>
								<span class="specimen-title">{sampleTitle}</span>
								<span class="specimen-meta">{sampleArtist} · {sampleHandle}</span>
							</div>
						</div>
					{/each}
				</div>
			</div>
		{/if}

		<div class="font-group">
			<div class="font-group-head">
				<span>Studio Fonts ({bundledFonts.length})</span>
			</div>
			<div class="font-grid">
				{#each bundledFonts as font (font.id)}
					{@const isActive = font.id === activeFontId}
					{@const family = loadedFamilies[font.id]}
					<div
						class="font-card"
						class:active={isActive}
						role="button"
						tabindex="0"
						aria-pressed={isActive}
						onclick={() => void selectFont(font)}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								void selectFont(font);
							}
						}}
					>
						<div class="font-card-head">
							<span class="font-name">{font.name}</span>
							<div class="font-card-badges">
								{#if isActive}
									<span class="font-active-pill">Active</span>
								{/if}
							</div>
						</div>
						<div
							class="font-specimen"
							style:font-family={family ? `"${family}", sans-serif` : undefined}
						>
							<span class="specimen-title">{sampleTitle}</span>
							<span class="specimen-meta">{sampleArtist} · {sampleHandle}</span>
						</div>
					</div>
				{/each}
			</div>
		</div>
	{/if}
</div>

<style>
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	.font-library {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.font-dropzone {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		padding: 14px 16px;
		border-radius: var(--radius-lg);
		border: 1px dashed var(--color-border-strong);
		background: var(--color-surface-inset);
		transition:
			border-color 140ms ease,
			background 140ms ease;
	}

	.font-dropzone.drag-over {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}

	.dropzone-copy {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
	}

	.dropzone-copy strong {
		font-size: var(--text-xs);
		color: var(--color-text-primary);
	}

	.dropzone-copy span {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	.dropzone-copy code {
		font-family: var(--font-mono);
		color: var(--color-text-secondary);
	}

	.dropzone-actions {
		display: flex;
		align-items: center;
		gap: var(--space-2);
	}

	.btn-upload-font,
	.btn-rerender-font {
		font-size: var(--text-xs);
		font-weight: 600;
		padding: 6px 12px;
		border-radius: var(--radius-md);
		cursor: pointer;
		white-space: nowrap;
	}

	.btn-upload-font {
		background: var(--color-surface-card);
		border: 1px solid var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.btn-upload-font:hover:not(:disabled) {
		border-color: var(--color-accent-interactive);
	}

	.btn-rerender-font {
		background: var(--color-accent-interactive);
		border: 1px solid var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}

	.btn-upload-font:disabled,
	.btn-rerender-font:disabled {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.font-banner {
		font-size: var(--text-xs);
		padding: 8px 12px;
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
	}

	.font-banner.ok {
		background: var(--color-status-ok-soft);
		border-color: var(--color-status-ok-border);
		color: var(--color-status-ok);
	}

	.font-banner.error {
		background: var(--color-status-danger-soft);
		border-color: var(--color-status-danger-border);
		color: var(--color-status-danger);
	}

	.font-empty {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.font-group {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.font-group-head {
		font-size: 10px;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--color-text-muted);
	}

	.font-grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
		gap: var(--space-2);
	}

	.compact .font-grid {
		max-height: 280px;
		overflow-y: auto;
		padding-right: 4px;
	}

	.font-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: var(--radius-lg);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		cursor: pointer;
		transition:
			border-color 140ms ease,
			background 140ms ease,
			transform 140ms ease;
	}

	.font-card:hover {
		border-color: var(--color-border-strong);
		background: var(--color-surface-raised);
	}

	.font-card.active {
		border-color: var(--color-accent-interactive);
		background: var(--color-accent-interactive-soft);
	}

	.font-card-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}

	.font-name {
		font-size: 11px;
		font-weight: 600;
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.font-card.active .font-name {
		color: var(--color-text-primary);
	}

	.font-card-badges {
		display: flex;
		align-items: center;
		gap: 5px;
		flex-shrink: 0;
	}

	.font-ext {
		font-family: var(--font-mono);
		font-size: 9px;
		padding: 1px 5px;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		color: var(--color-text-muted);
	}

	.font-active-pill {
		font-size: 9px;
		font-weight: 700;
		padding: 1px 6px;
		border-radius: var(--radius-full);
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
	}

	.font-delete-btn {
		border: none;
		background: transparent;
		color: var(--color-text-muted);
		font-size: 11px;
		cursor: pointer;
		padding: 0 3px;
		line-height: 1;
	}

	.font-delete-btn:hover {
		color: var(--color-status-danger);
	}

	.font-specimen {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 8px 10px;
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		color: var(--color-text-primary);
	}

	.specimen-title {
		font-size: 18px;
		line-height: 1.18;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		text-shadow: 0 1px 6px var(--color-overlay-scrim-strong);
	}

	.specimen-meta {
		font-size: 12px;
		color: var(--color-text-secondary);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
