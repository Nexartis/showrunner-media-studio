<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
	import { onMount } from 'svelte';
	import { formatBytes } from '$lib/utils/format';
	import { notifyStorageRecovered } from '$lib/studio/storage-recovery';
	import type {
		DiscoveredVolume,
		StorageKind,
		StorageLocationStatus,
		StorageRole,
		StorageRoleMeta
	} from '$lib/server/storage-locations';

	type WorkingStorageStatus = {
		activeId: string | null;
		activePath: string | null;
		selectedId: string | null;
		selectedPath: string | null;
		online: boolean;
		restartRequired: boolean;
	};
	let workingStorage = $state<WorkingStorageStatus | null>(null);
	let confirmWorkingId = $state<string | null>(null);
	let locations = $state<StorageLocationStatus[]>([]);
	let discoveredVolumes = $state<DiscoveredVolume[]>([]);
	let rolesCatalog = $state<StorageRoleMeta[]>([]);
	let loading = $state(true);
	let busyId = $state<string | null>(null);
	let savingNew = $state(false);
	let connectingSmb = $state(false);
	let confirmRemoveId = $state<string | null>(null);
	let statusNotice = $state('');
	let statusError = $state('');

	let newLabel = $state('');
	let newPath = $state('');
	let newKind = $state<StorageKind>('nas');
	let newSmbUrl = $state('');
	let newRoles = $state<StorageRole[]>(['media_library', 'published_archive']);
	let smbConnectHost = $state('');

	const isMutating = $derived(Boolean(busyId) || savingNew || connectingSmb);

	async function refreshStorage() {
		loading = true;
		statusError = '';
		try {
			const res = await fetch('/api/local/storage', { cache: 'no-store' });
			const data = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				locations?: StorageLocationStatus[];
				discoveredVolumes?: DiscoveredVolume[];
				rolesCatalog?: StorageRoleMeta[];
				workingStorage?: WorkingStorageStatus | null;
				message?: string;
				error?: string;
			};
			if (!res.ok || !data.ok) {
				statusError = data.message ?? data.error ?? `HTTP ${res.status}`;
				return;
			}
			locations = data.locations ?? [];
			discoveredVolumes = data.discoveredVolumes ?? [];
			rolesCatalog = data.rolesCatalog ?? [];
			workingStorage = data.workingStorage ?? null;
		} catch (err) {
			statusError = err instanceof Error ? err.message : 'Could not load storage locations.';
		} finally {
			loading = false;
		}
	}

	async function postStorage(payload: Record<string, unknown>) {
		try {
			const res = await fetch('/api/local/storage', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const data = (await res.json().catch(() => ({}))) as {
				ok?: boolean;
				locations?: StorageLocationStatus[];
				discoveredVolumes?: DiscoveredVolume[];
				rolesCatalog?: StorageRoleMeta[];
				workingStorage?: WorkingStorageStatus | null;
				message?: string;
				error?: string;
			};
			if (data.workingStorage) workingStorage = data.workingStorage;
			if (Array.isArray(data.locations)) locations = data.locations;
			if (Array.isArray(data.discoveredVolumes)) discoveredVolumes = data.discoveredVolumes;
			if (Array.isArray(data.rolesCatalog)) rolesCatalog = data.rolesCatalog;
			return {
				ok: res.ok && Boolean(data.ok),
				data: res.ok
					? data
					: {
							...data,
							message: data.message ?? data.error ?? `Request failed (HTTP ${res.status}).`
						}
			};
		} catch (err) {
			return {
				ok: false,
				data: {
					message: err instanceof Error ? err.message : 'Network error updating storage.'
				}
			};
		}
	}

	async function selectWorkingStorage(loc: StorageLocationStatus) {
		busyId = loc.id;
		statusError = '';
		statusNotice = '';
		try {
			const { ok, data } = await postStorage({ action: 'set_working_storage', id: loc.id });
			if (!ok) statusError = data.message ?? data.error ?? 'Working storage could not be verified.';
			else confirmWorkingId = null;
		} finally {
			busyId = null;
		}
	}

	async function quickAddVolume(vol: DiscoveredVolume) {
		busyId = vol.path;
		statusError = '';
		statusNotice = '';
		try {
			const defaultRoles: StorageRole[] =
				vol.kind === 'nas' ? ['media_library', 'published_archive'] : ['media_library'];
			const label = vol.kind === 'nas' ? `NAS · ${vol.name}` : vol.name;
			const { ok, data } = await postStorage({
				action: 'add',
				label,
				path: vol.path,
				kind: vol.kind,
				smbUrl: vol.smbUrl,
				roles: defaultRoles
			});
			if (!ok) {
				statusError = data.message ?? data.error ?? 'Failed to add storage volume.';
			} else {
				statusNotice = `Added ${label} to Showrunner Media Studio.`;
			}
		} finally {
			busyId = null;
		}
	}

	async function handleAddCustom(event: Event) {
		event.preventDefault();
		if (!newPath.trim()) {
			statusError = 'Enter an absolute folder or mount path (e.g. /Volumes/MediaArchive).';
			return;
		}
		savingNew = true;
		statusError = '';
		statusNotice = '';
		try {
			const { ok, data } = await postStorage({
				action: 'add',
				label: newLabel.trim() || undefined,
				path: newPath.trim(),
				kind: newKind,
				smbUrl: newSmbUrl.trim() || null,
				roles: newRoles
			});
			if (!ok) {
				statusError = data.message ?? data.error ?? 'Could not save storage location.';
				return;
			}
			statusNotice = `Saved storage location ${newLabel.trim() || newPath.trim()}.`;
			newLabel = '';
			newPath = '';
			newSmbUrl = '';
		} finally {
			savingNew = false;
		}
	}

	function toggleNewRole(role: StorageRole) {
		if (newRoles.includes(role)) {
			newRoles = newRoles.filter((r) => r !== role);
		} else {
			newRoles = [...newRoles, role];
		}
	}

	async function toggleLocationRole(loc: StorageLocationStatus, role: StorageRole) {
		busyId = loc.id;
		statusError = '';
		statusNotice = '';
		try {
			const nextRoles = loc.roles.includes(role)
				? loc.roles.filter((r) => r !== role)
				: [...loc.roles, role];
			const { ok, data } = await postStorage({
				action: 'update',
				id: loc.id,
				roles: nextRoles
			});
			if (!ok) {
				statusError = data.message ?? data.error ?? 'Could not update storage roles.';
			} else {
				statusNotice = `Updated roles for ${loc.label}.`;
			}
		} finally {
			busyId = null;
		}
	}

	async function toggleLocationEnabled(loc: StorageLocationStatus) {
		busyId = loc.id;
		statusError = '';
		statusNotice = '';
		try {
			const { ok, data } = await postStorage({
				action: 'update',
				id: loc.id,
				enabled: !loc.enabled
			});
			if (!ok) {
				statusError = data.message ?? data.error ?? 'Could not update storage state.';
			}
		} finally {
			busyId = null;
		}
	}

	async function reconnectLocation(loc: StorageLocationStatus) {
		busyId = loc.id;
		statusError = '';
		statusNotice = '';
		try {
			const { ok, data } = await postStorage({
				action: 'reconnect',
				id: loc.id
			});
			if (!ok) {
				statusError = data.message ?? data.error ?? 'Could not reconnect NAS share.';
			} else {
				statusNotice = data.message ?? `Reconnected ${loc.label}.`;
				notifyStorageRecovered({ locationId: loc.id, label: loc.label });
			}
		} finally {
			busyId = null;
		}
	}

	async function removeLocation(loc: StorageLocationStatus) {
		busyId = loc.id;
		confirmRemoveId = null;
		statusError = '';
		statusNotice = '';
		try {
			const { ok, data } = await postStorage({
				action: 'remove',
				id: loc.id
			});
			if (!ok) {
				statusError = data.message ?? data.error ?? 'Could not remove storage location.';
			} else {
				statusNotice = `Removed ${loc.label} from Studio storage.`;
			}
		} finally {
			busyId = null;
		}
	}

	async function openSmbDialog() {
		connectingSmb = true;
		statusError = '';
		statusNotice = '';
		try {
			const { ok, data } = await postStorage({
				action: 'open_smb_dialog',
				host: smbConnectHost.trim()
			});
			if (!ok) {
				statusError = data.message ?? data.error ?? 'Could not open native SMB Connect dialog.';
			} else {
				statusNotice = data.message ?? 'Opened macOS Connect to Server dialog.';
			}
		} finally {
			connectingSmb = false;
		}
	}

	const unconfiguredVolumes = $derived(discoveredVolumes.filter((v) => !v.configuredId));

	onMount(() => {
		void refreshStorage();
	});
</script>

<section class="storage-card" data-testid="settings-storage-locations">
	<div class="storage-head">
		<div>
			<h2 class="storage-title">Storage Locations</h2>
			<p class="storage-desc">
				Connect a local folder, external drive or network share. Library browsing and published
				archives can use separate locations.
			</p>
		</div>
		<div class="storage-head-actions">
			<button
				type="button"
				class="btn-secondary"
				disabled={loading || isMutating}
				onclick={() => void refreshStorage()}
			>
				{loading ? 'Scanning…' : 'Refresh Volumes'}
			</button>
		</div>
	</div>

	{#if workingStorage}
		<div class="location-card" data-testid="working-storage">
			<h3 class="location-name">Working storage for all workflows</h3>
			<span class="mono path-text"
				>{workingStorage.activePath ?? 'Default workstation folders'}</span
			>
			<p class="storage-desc">
				Downloads, previews, branded videos, imports, research, analysis, render files and
				compilations use this location. Settings, credentials and databases stay on this computer.
			</p>
			{#if !workingStorage.online}
				<p class="storage-alert error" role="alert">
					Working storage is unavailable. Reconnect the volume to resume media work. Studio will not
					switch drives automatically.
				</p>
			{/if}
			{#if workingStorage.restartRequired}
				<p class="storage-alert ok" role="status">
					Restart Studio to use <span class="mono path-text">{workingStorage.selectedPath}</span>.
					Finish any running jobs first.
				</p>
			{/if}
		</div>
	{/if}

	{#if statusError}
		<p class="storage-alert error" role="alert">{statusError}</p>
	{/if}
	{#if statusNotice}
		<p class="storage-alert ok" role="status">{statusNotice}</p>
	{/if}

	{#if unconfiguredVolumes.length > 0}
		<div class="discovered-strip">
			<div class="strip-label">Detected Mounted Volumes (Ready to Add)</div>
			<div class="discovered-list">
				{#each unconfiguredVolumes as vol (vol.path)}
					<div class="discovered-item">
						<div class="discovered-meta">
							<span class="kind-pill">{vol.kind.toUpperCase()}</span>
							<strong>{vol.name}</strong>
							<span class="mono path-text">{vol.path}</span>
							{#if vol.totalBytes !== null}
								<span class="cap-text">
									{formatBytes(vol.freeBytes)} free of {formatBytes(vol.totalBytes)}
								</span>
							{/if}
						</div>
						<button
							type="button"
							class="btn-primary"
							disabled={isMutating}
							onclick={() => void quickAddVolume(vol)}
						>
							{busyId === vol.path ? 'Adding…' : '+ Add Storage'}
						</button>
					</div>
				{/each}
			</div>
		</div>
	{/if}

	<div class="configured-list">
		{#if loading && locations.length === 0}
			<p class="empty-note" role="status">Scanning storage locations…</p>
		{:else if locations.length === 0}
			<p class="empty-note">
				No custom storage locations configured yet. Add a detected volume above or register a
				local/NAS path below.
			</p>
		{/if}
		{#each locations as loc (loc.id)}
			{@const pinned = loc.id === workingStorage?.activeId || loc.id === workingStorage?.selectedId}
			<article class="location-card" class:disabled={!loc.enabled}>
				<div class="location-top">
					<div class="location-identity">
						<span class="kind-pill">{loc.kind.toUpperCase()}</span>
						<span class="status-pill" class:online={loc.online} class:offline={!loc.online}>
							{loc.online ? 'Connected' : 'Offline'}
						</span>
						<h3 class="location-name">{loc.label}</h3>
					</div>
					<div class="location-actions">
						{#if workingStorage && loc.enabled && loc.online}
							{#if loc.id === workingStorage.selectedId}
								<span class="kind-pill"
									>{workingStorage.restartRequired ? 'After restart' : 'Working storage'}</span
								>
							{:else if confirmWorkingId !== loc.id}
								<button
									type="button"
									class="btn-secondary"
									disabled={isMutating}
									onclick={() => (confirmWorkingId = loc.id)}>Use for all workflows</button
								>
							{/if}
						{/if}
						{#if !loc.online && loc.smbUrl}
							<button
								type="button"
								class="btn-secondary"
								disabled={isMutating}
								onclick={() => void reconnectLocation(loc)}
							>
								Reconnect NAS
							</button>
						{/if}
						<button
							type="button"
							class="btn-secondary"
							disabled={isMutating || pinned}
							onclick={() => void toggleLocationEnabled(loc)}
						>
							{loc.enabled ? 'Pause' : 'Enable'}
						</button>
						{#if confirmRemoveId === loc.id}
							<button
								type="button"
								class="btn-danger"
								disabled={isMutating}
								onclick={() => void removeLocation(loc)}
							>
								Confirm Remove
							</button>
							<button
								type="button"
								class="btn-secondary"
								disabled={isMutating}
								onclick={() => (confirmRemoveId = null)}
							>
								Cancel
							</button>
						{:else}
							<button
								type="button"
								class="btn-secondary"
								disabled={isMutating || pinned}
								onclick={() => (confirmRemoveId = loc.id)}
							>
								Remove
							</button>
						{/if}
					</div>
				</div>

				{#if confirmWorkingId === loc.id}
					<p class="storage-desc">
						Studio will test this location and use a dedicated folder after restart. Existing files
						stay where they are. Transfer any projects you need before switching.
					</p>
					<div class="location-actions">
						<button
							type="button"
							class="btn-primary"
							disabled={isMutating || !loc.online || !loc.enabled}
							onclick={() => void selectWorkingStorage(loc)}
							>{busyId === loc.id ? 'Testing…' : 'Test and save'}</button
						>
						<button
							type="button"
							class="btn-secondary"
							disabled={isMutating}
							onclick={() => (confirmWorkingId = null)}>Cancel</button
						>
					</div>
				{/if}
				<div class="location-paths">
					<span class="mono path-text">{loc.path}</span>
					{#if loc.smbUrl}
						<span class="mono smb-text">{loc.smbUrl}</span>
					{/if}
					{#if loc.online && loc.totalBytes !== null}
						{@const pctUsed = Math.min(100, Math.max(0, loc.usedPercent ?? 0))}
						<div class="capacity-meter-wrap">
							<div class="capacity-meter-track" aria-hidden="true">
								<div
									class="capacity-meter-fill"
									class:warn={pctUsed >= 85 && pctUsed < 95}
									class:danger={pctUsed >= 95}
									style:width={`${pctUsed}%`}
								></div>
							</div>
							<span class="cap-text">
								{formatBytes(loc.freeBytes)} free · {formatBytes(loc.usedBytes)} / {formatBytes(
									loc.totalBytes
								)}
								({pctUsed}% used)
							</span>
						</div>
					{/if}
				</div>

				<fieldset class="roles-fieldset">
					<legend class="sr-only">Assigned roles for {loc.label}</legend>
					<div class="roles-grid">
						{#each rolesCatalog as role (role.id)}
							<label class="role-toggle" title={role.description}>
								<input
									type="checkbox"
									checked={loc.roles.includes(role.id)}
									disabled={isMutating}
									onchange={() => void toggleLocationRole(loc, role.id)}
								/>
								<span>
									<strong>{role.label}</strong>
									<small>{role.description}</small>
								</span>
							</label>
						{/each}
					</div>
				</fieldset>
			</article>
		{/each}
	</div>

	<div class="add-storage-grid">
		<form class="add-form" onsubmit={handleAddCustom}>
			<h3 class="sub-heading">Add Storage Path</h3>
			<div class="form-row">
				<label class="form-field">
					<span>Display Label</span>
					<input
						type="text"
						class="settings-input"
						placeholder="e.g. Synology NAS · Production"
						bind:value={newLabel}
					/>
				</label>
				<label class="form-field">
					<span>Storage Type</span>
					<select class="settings-input" bind:value={newKind}>
						<option value="nas">Network NAS (SMB / NFS)</option>
						<option value="external">External USB / Thunderbolt Drive</option>
						<option value="local">Local Folder</option>
					</select>
				</label>
			</div>
			<div class="form-row">
				<label class="form-field">
					<span>Mount or Folder Path</span>
					<input
						type="text"
						class="settings-input mono"
						placeholder="/Volumes/MediaArchive"
						bind:value={newPath}
						required
					/>
				</label>
				<label class="form-field">
					<span>SMB Reconnect URL (optional)</span>
					<input
						type="text"
						class="settings-input mono"
						placeholder="smb://user@nas.local/share"
						bind:value={newSmbUrl}
					/>
				</label>
			</div>

			<fieldset class="roles-fieldset">
				<legend class="fieldset-legend">Use this storage for</legend>
				<div class="new-roles-row">
					{#each rolesCatalog as role (role.id)}
						<label class="role-chip">
							<input
								type="checkbox"
								checked={newRoles.includes(role.id)}
								disabled={isMutating}
								onchange={() => toggleNewRole(role.id)}
							/>
							<span>{role.label}</span>
						</label>
					{/each}
				</div>
			</fieldset>

			<div class="form-actions">
				<button type="submit" class="btn-primary" disabled={isMutating}>
					{savingNew ? 'Saving…' : 'Add Storage Location'}
				</button>
			</div>
		</form>

		<div class="smb-connect-box">
			<h3 class="sub-heading">Connect New Network Share (macOS SMB)</h3>
			<p class="smb-desc">
				Opens macOS Finder&apos;s native sign-in window so your NAS credentials stay in Apple
				Keychain. Once mounted, click <strong>Refresh Volumes</strong> above to assign roles.
			</p>
			<form
				class="smb-connect-row"
				onsubmit={(e) => {
					e.preventDefault();
					void openSmbDialog();
				}}
			>
				<label class="sr-only" for="smb-connect-host">NAS hostname or IP address</label>
				<input
					id="smb-connect-host"
					type="text"
					class="settings-input mono"
					placeholder="e.g. nas.local or 192.168.1.10"
					bind:value={smbConnectHost}
				/>
				<button type="submit" class="btn-secondary" disabled={isMutating}>
					{connectingSmb ? 'Opening…' : 'Connect SMB Share…'}
				</button>
			</form>
		</div>
	</div>
</section>

<style>
	.storage-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
		padding: var(--space-5);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-xl);
		background: var(--color-surface-card);
	}

	.storage-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: var(--space-4);
		flex-wrap: wrap;
	}

	.storage-title {
		margin: 0;
		font-size: var(--text-md);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}

	.storage-desc {
		margin: var(--space-1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
		max-width: 780px;
	}

	.storage-alert {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
	}

	.storage-alert.error {
		border: 1px solid var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.storage-alert.ok {
		border: 1px solid var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.discovered-strip {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
		padding: var(--space-3);
		border: 1px dashed var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}

	.strip-label {
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}

	.discovered-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	.discovered-item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}

	.discovered-meta {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
		font-size: var(--text-xs);
	}

	.configured-list {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.empty-note {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.location-card {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
		padding: var(--space-4);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-lg);
		background: var(--color-surface-sunken);
	}

	.location-card.disabled {
		opacity: 0.65;
	}

	.location-top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		flex-wrap: wrap;
	}

	.location-identity {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.location-name {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}

	.location-actions {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.kind-pill,
	.status-pill {
		font-size: var(--text-2xs);
		font-weight: var(--weight-bold);
		padding: var(--space-1) var(--space-2);
		border-radius: var(--radius-md);
		border: 1px solid var(--color-border-subtle);
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
	}

	.status-pill.online {
		border-color: var(--color-status-ok-border);
		background: var(--color-status-ok-soft);
		color: var(--color-status-ok);
	}

	.status-pill.offline {
		border-color: var(--color-status-danger-border);
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
	}

	.location-paths {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		flex-wrap: wrap;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.mono {
		font-family: var(--font-mono);
	}

	.path-text,
	.smb-text {
		word-break: break-all;
	}

	.cap-text {
		color: var(--color-text-secondary);
	}

	.roles-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
		gap: var(--space-2);
	}

	.role-toggle {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
		padding: var(--space-2);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-card);
		cursor: pointer;
		font-size: var(--text-xs);
	}

	.role-toggle strong {
		display: block;
		color: var(--color-text-primary);
	}

	.role-toggle small {
		display: block;
		color: var(--color-text-muted);
		font-size: var(--text-2xs);
		margin-top: var(--space-1);
	}

	.add-storage-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
		gap: var(--space-4);
		padding-top: var(--space-3);
		border-top: 1px solid var(--color-border-subtle);
	}

	.add-form,
	.smb-connect-box {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}

	.sub-heading {
		margin: 0;
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		color: var(--color-text-primary);
	}

	.smb-desc {
		margin: 0;
		font-size: var(--text-xs);
		color: var(--color-text-muted);
	}

	.form-row {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: var(--space-2);
	}

	.form-field {
		display: flex;
		flex-direction: column;
		gap: var(--space-1);
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
	}

	.roles-fieldset {
		border: none;
		margin: 0;
		padding: 0;
	}

	.fieldset-legend {
		font-size: var(--text-xs);
		color: var(--color-text-secondary);
		margin-bottom: var(--space-1);
		padding: 0;
	}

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

	.settings-input {
		min-height: 38px;
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--color-border-strong);
		border-radius: var(--radius-md);
		background: var(--color-surface-inset);
		color: var(--color-text-primary);
		font-size: var(--text-xs);
	}

	.new-roles-row {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.role-toggle input[type='checkbox'],
	.role-chip input[type='checkbox'] {
		accent-color: var(--color-accent-interactive);
	}

	.role-toggle:has(input:checked),
	.role-chip:has(input:checked) {
		border-color: var(--color-accent-interactive-border);
		background: var(--color-accent-interactive-soft);
	}

	.role-chip {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-1) var(--space-2);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		background: var(--color-surface-sunken);
		font-size: var(--text-xs);
		cursor: pointer;
	}

	.role-toggle:hover,
	.role-chip:hover {
		border-color: var(--color-border-strong);
	}

	.smb-connect-row {
		display: flex;
		gap: var(--space-2);
		flex-wrap: wrap;
	}

	.smb-connect-row .settings-input {
		flex: 1;
		min-width: 180px;
	}

	.btn-primary {
		background: var(--color-accent-interactive);
		color: var(--color-text-on-accent);
		border: 1px solid var(--color-accent-interactive);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-bold);
		padding: var(--space-2) var(--space-4);
		cursor: pointer;
	}

	.btn-primary:hover:not(:disabled) {
		filter: brightness(1.08);
	}

	.btn-secondary {
		background: var(--color-surface-card);
		color: var(--color-text-secondary);
		border: 1px solid var(--color-border-subtle);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: var(--space-2) var(--space-3);
		cursor: pointer;
	}

	.btn-secondary:hover:not(:disabled) {
		border-color: var(--color-border-strong);
		color: var(--color-text-primary);
	}

	.btn-danger {
		background: var(--color-status-danger-soft);
		color: var(--color-status-danger);
		border: 1px solid var(--color-status-danger-border);
		border-radius: var(--radius-md);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		padding: var(--space-2) var(--space-3);
		cursor: pointer;
	}

	.btn-primary:disabled,
	.btn-secondary:disabled,
	.btn-danger:disabled {
		opacity: 0.55;
		cursor: not-allowed;
	}

	.capacity-meter-wrap {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin-top: 2px;
	}

	.capacity-meter-track {
		width: 100%;
		max-width: 340px;
		height: 6px;
		border-radius: var(--radius-full);
		background: var(--color-surface-inset);
		border: 1px solid var(--color-border-subtle);
		overflow: hidden;
	}

	.capacity-meter-fill {
		height: 100%;
		background: var(--color-status-ok);
		border-radius: var(--radius-full);
	}

	.capacity-meter-fill.warn {
		background: var(--color-status-warn);
	}

	.capacity-meter-fill.danger {
		background: var(--color-status-danger);
	}
</style>
