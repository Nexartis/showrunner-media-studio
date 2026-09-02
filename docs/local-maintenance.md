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

Stop the sidecar, then create and verify a coherent WIP snapshot before changing the app version:

```sh
pnpm sidecar:stop
MEDIA_STUDIO_MAINTENANCE_OFFLINE=1 pnpm maintenance:prepare-upgrade
pnpm maintenance:verify -- <snapshot-id>
```

Snapshots require a stopped sidecar so SQLite and custody files form one point-in-time set. The manifest records the application build, package version, `package.json` and lockfile hashes, applied SQLite migrations, database integrity, custody bindings, and per-file hashes. Its operation ID includes the data digest, so changed WIP creates a new snapshot while an exact retry reuses the verified receipt.

Rollback is a verified dry run by default:

```sh
pnpm maintenance:rollback-data -- <snapshot-id>
```

To apply it, stop the sidecar, then explicitly confirm offline maintenance:

```sh
pnpm sidecar:stop
MEDIA_STUDIO_MAINTENANCE_OFFLINE=1 pnpm maintenance:rollback-data -- <snapshot-id> --apply
pnpm sidecar:start
```

Applied data rollback first verifies that the checked-out build, package manifest, and lockfile exactly match the snapshot evidence. It then creates a `pre-rollback` safety snapshot, restores through a sibling staging directory, atomically swaps the data directory, and retains the displaced directory at the printed recovery path. Repeating the same operation returns the durable receipt instead of creating another backup.

Application source is owned by Git or the package manager, not by the sidecar data script. Restore the recorded build and lockfile through that owner before applying data rollback. The command is deliberately named `rollback-data` because it will never overwrite a live source checkout.

Before uninstalling application code, preserve WIP:

```sh
pnpm sidecar:stop
MEDIA_STUDIO_MAINTENANCE_OFFLINE=1 pnpm maintenance:prepare-package-uninstall
MEDIA_STUDIO_MAINTENANCE_OFFLINE=1 pnpm maintenance:retire-runtime -- --apply
```

Preparation copies a verified snapshot outside the installation root (by default under `~/.media-studio-recovery/musicvideoshow-media-studio`). Runtime retirement atomically moves active data to that recovery root and writes a durable resource-disposition receipt. It is idempotent for the same operation ID. Application source remains owned by Git or the package manager and may be removed only after the external snapshot and receipt verify; the lifecycle intentionally does not call a source-checkout deletion an “uninstall.”
