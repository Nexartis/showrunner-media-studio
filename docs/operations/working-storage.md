<!-- SPDX-License-Identifier: MIT -->
# Desktop working storage

In **Settings → Storage Locations**, add a dedicated local folder, mounted drive or network share. On macOS, connect SMB shares with Finder. Keep the password in the system credential store. Grant the desktop app access to network volumes if macOS asks.

Select **Use for all workflows → Test and save**. Studio creates a dedicated workspace below `Showrunner-Media-Studio` and tests writing, renaming and reading in each working folder. The active destination stays in effect until restart. Finish active jobs before restarting.

| Data | Location |
| --- | --- |
| Downloads, download journal, labels attached to media, branded files | `intake` under the working folder |
| Imports, source copies, analysis, keyframes, project outputs | `artifacts` under the working folder |
| Compilation state, caches, temporary segments, review renders, masters, delivery packages | `artifacts/dj-sets-drafts-v2` |
| SIGNAL research captures, notes and media | `signal/content` |
| Credentials, app preferences, models, watermark, SQLite databases and journals | Workstation app support folder |
| Library browsing and published archives | Volumes with the corresponding separate roles |

The setting is specific to this desktop installation. Remote encoders, HLS services and broadcast schedules are unchanged. The media cache limit applies to the selected destination. Review the limit and automatic cleanup policy in Branding Review before resuming automatic processing. Choose **Off** for the cache limit when the storage must retain every file.

## Moving existing projects

Changing the preference leaves existing files in place. The previous working folder may contain the only copy of some media.

1. Pause intake and finish or stop jobs. Record the incoming queue, reviews and compilation state. Exit Studio and verify the bundled worker has stopped.
2. Back up the local settings and databases. Copy media and project metadata to the new workspace without overwriting other projects. Keep the catalog database and all its SQLite sidecars local. Preserve relative names, modification times and any paths used in older manifests. If the destination does not support hard links, allow space for each linked file.
3. Check checksums and file counts, including partially downloaded files. Retain compatibility paths for absolute references when moving an existing installation. Avoid changing prior approvals or render receipts.
4. Restart, verify the active folder in Settings and test download, review and compiler access. Reconcile the queue with the snapshot. Only remove verified duplicates after authorization. Keep a separate backup of unique NAS data.

## Recovery

An offline or mismatched volume blocks media APIs and background intake. Settings remains accessible. Reconnect the original share under its expected path, then refresh. If the server name, mount point, or workspace identity changed, investigate before changing the selected location. A different folder with the same name cannot substitute for the workspace marker.

The workstation preference is `working-storage.json` beside `control-plane.db`. It contains a location ID, volume path, workspace name and a random identity matched against `.studio-workspace-id`. The volume registry remains in `storage-locations.json`. Never put credentials in these files. An active or pending working location must be replaced and Studio restarted before removing or disabling it.

For rollback, stop the app, preserve any new NAS files, and restore the previous preference and its corresponding media paths together. Keep the NAS mounted while older records reference it. Do not replace a missing network workspace with empty local folders.
