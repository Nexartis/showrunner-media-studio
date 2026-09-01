# Local project transfer and WIP maintenance

The local sidecar keeps its SQLite control plane and media custody under `.media-studio/`. Project bundles and lifecycle snapshots preserve that work without sending it to a cloud service.

## Project export and import

With the sidecar running, export a project to an explicit new file:

```sh
pnpm project:export -- <project-id> ./exports/<project-id>.media-studio.json
```

The authenticated loopback API writes a versioned manifest containing the project, immutable briefs, outbox state, fixture jobs, review/handoff evidence, and custody media. The payload and every media item carry SHA-256 evidence. Export refuses to read a custody locator outside the sidecar artifact root and the command refuses to overwrite an existing file.

Import into a sidecar for the same tenant:

```sh
pnpm project:import -- ./exports/<project-id>.media-studio.json
```

Import validates the manifest, hashes, safe relative paths, tenant, table shape, and project/job relationships before changing SQLite. Media is staged before a single SQLite transaction. Existing project IDs or artifact directories are never overwritten; a failed transaction removes staged media.

## Upgrade, rollback, and uninstall preparation

Create and verify an atomic WIP snapshot before changing the app version:

```sh
pnpm maintenance:prepare-upgrade
pnpm maintenance:verify -- <snapshot-id>
```

The SQLite backup API captures a consistent database while the sidecar is running. Artifacts are copied with a versioned manifest and per-file hashes to `.sidecar/wip-snapshots/`. An upgrade changes application files only; it must not delete `.media-studio/` or `.sidecar/wip-snapshots/`.

Rollback is a verified dry run by default:

```sh
pnpm maintenance:rollback -- <snapshot-id>
```

To apply it, stop the sidecar, then explicitly confirm offline maintenance:

```sh
pnpm sidecar:stop
MEDIA_STUDIO_MAINTENANCE_OFFLINE=1 pnpm maintenance:rollback -- <snapshot-id> --apply
pnpm sidecar:start
```

Applied rollback first creates a `pre-rollback` safety snapshot, restores through a sibling staging directory, atomically swaps the data directory, and retains the displaced directory at the printed recovery path. It never silently deletes the previous data.

Before uninstalling application code, preserve WIP:

```sh
pnpm maintenance:prepare-uninstall
```

This command only creates a verified snapshot. It does not uninstall the application and does not remove the active data. Keep `.media-studio/` and `.sidecar/wip-snapshots/` until the snapshot has been copied to durable storage and independently verified.
