<!-- SPDX-License-Identifier: MIT -->
# Studio production

Use the reviewed Studio prod commit in a clean checkout. The four Workers form one release.
The desktop Co-Drive gateway has its own authenticated endpoint. Never put desktop credentials in Studio Workers.

1. Confirm the promoted Git tree matches the checked dev tree and run `pnpm run config:verify:deploy` and `pnpm run test:fleet-conformance`. Record current Worker versions, routes, queue consumers and the D1 Time Travel bookmark before changing anything.
2. Verify the production D1 by ID. Rehearse pending migrations locally on the corresponding schema. Compare the remote migration journal and apply only the expected pending migrations using `wrangler d1 migrations apply STUDIO_DB --config wrangler.generation.jsonc --env prod --remote`. Check the journal and foreign keys again.
3. Confirm the private production bucket and both generation queues match the manifests. Check the immutable quality image digest in the account registry. Its repository name reflects the build location. Production runs a separate application, Durable Object namespace and R2 binding. Rebuild and review the digest when the inspector or Dockerfile changes.
4. For first deployment, provide one new private JSON file outside the checkout containing only ASSET_BROKER_SECRET via STUDIO_BROKER_SECRETS_FILE. Use the same strong secret on web, generation and assets. Remove the temporary file and unset the variable after bootstrap. Routine deployments preserve existing secrets.
5. Run `pnpm run deploy:prod:quality`, `pnpm run deploy:prod:assets`, `pnpm run deploy:prod:generation`, then `pnpm run deploy:prod:web`. Stop on any error. Verify each active version, source tag and bindings. Verify the queue consumer and workflow, production container namespace, asset /health and web /api/health. Keep paid generation locked until separately approved. Do not test publication with live customer content.

For rollback stop admission first. Revert to the recorded compatible versions in reverse order. On a first deployment with no previous versions, detach the new public routes and pause queue delivery. Retain all data. Use a D1 restore only after reconciling post-checkpoint writes and confirming recovery scope.
