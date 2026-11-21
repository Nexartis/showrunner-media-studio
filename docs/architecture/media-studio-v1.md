# Media Studio v1 architecture

- Status: accepted target architecture
- Approved: 2026-08-31
- Mode: development; pull requests target `dev`
- Product: The AI Music Video Show Media Studio

## Outcome

The Studio is a local-first production sidecar that creates verified channel
bumpers and 30-second micro-drama clips, then hands approved masters to the
existing Nexartis media rail. It is a separate product from Showrunner,
BroadcastCubi, Creator Cubi 2, Jade, and Ozzy.

## Reference baseline

Implementation started from the locally refreshed BroadcastCubi development
baseline `broadcastcubi-link-new@6163ef4` (2026-08-30), including its
Cloudflare service-binding, Sentinel authentication, observability, custom
domain, and release-gate conventions. Media Studio advances the framework
baseline to Svelte 5.57.1, SvelteKit 3.1.1, Vite 8.2.4, Vitest 4.1.11, and
Wrangler 4.125.0. SvelteKit configuration lives in `studio.config.ts`, passed
through the Vite plugin; private configuration is explicitly declared in
`src/env.ts`. The Node and Cloudflare adapters preserve their separate runtime
binding seams. Product truth and runtime boundaries were re-derived for a
generation studio rather than copied from BroadcastCubi's playback domain.

## Authority boundary

The Studio may author:

- creative projects and immutable generation specifications;
- rights, consent, budget, and provider-admission snapshots;
- provider task observations and classified failures;
- local and development media custody;
- candidate versions, finishing manifests, QC reports, approvals, and
  execution receipts.

The Studio must not author:

- Sentinel identity, account state, or global roles;
- Registry content or media facts except through the RIC/Gateway command seam;
- Showrunner playlists, wheels, or programming truth;
- BroadcastCubi catalog, schedule, HLS, or play-record truth;
- Kraken membership or collaboration authority.

## Ports and adapters

Domain types are provider-neutral: `MediaGenerationProvider`,
`GenerationSpec`, `GenerationTaskRef`, and `GeneratedMediaArtifact`.
Seedance, BytePlus, endpoint names, and model identifiers exist only in the
provider adapter and configuration.

The application has one core and two host adapters:

1. The local host binds the SvelteKit UI/API to loopback, stores durable
   project/job metadata in SQLite, stores large media in a content-addressed
   artifact root, and keeps provider credentials in the operating-system
   keychain or sealed supervisor custody.
2. The Cloudflare development host uses D1 for canonical control-plane rows,
   private R2 for media, Queue ingress for resilient admission, and Workflows
   for the durable provider saga.

Dexie is a browser projection for drafts, cursor state, and the crash-safe
outbox. Yjs/Kraken synchronizes the exact creative request—including format,
duration, output profile, prompt controls, timing plan, and image-reference
roles—plus comments, candidate selections, annotations, and presence. Neither
is authoritative for provider execution, approval, publishing, credentials,
or media bytes.

The default workspace deliberately exposes one creative decision at a time.
Bumper and micro-drama modes share the same sparse editing surface; changing
mode preserves the user's prompt and rights-cleared references. PNG and JPEG
uploads can be assigned as character, logo, location, style, prop, or general
references without granting collaborators execution or approval authority.

## Generation saga

The version 1 lifecycle is:

`draft → validating → admitted/refused → submission_started → submitted → queued → running → succeeded_pending_ingest → ingesting → ready_for_review → approved/rejected`

Recovery and terminal states include `submission_unknown`,
`cancel_requested`, `cancelled`, `failed`, `expired`,
`ingest_failed`, and `quarantined`.

Before provider submission, the Studio persists the immutable specification,
input digest, actor, rights snapshot, policy revision, budget, and local
idempotency key. Queue delivery and Workflow steps are idempotent. A lost
provider response after submission becomes `submission_unknown`; the Studio
does not repeat a paid call automatically.

The initial adapter targets `dreamina-seedance-2-5-260628`. Polling is the
completion mechanism. Provider callbacks remain disabled until authenticity,
replay protection, and delivery semantics are independently proven.

Successful provider output is streamed immediately into Studio custody,
SHA-256 hashed, container- and duration-validated, and quarantined on any
integrity or media-policy failure. Temporary provider URLs are never published
or scheduled.

## Media finishing and provenance

The raw provider output remains immutable. Local finishing creates a successor
delivery artifact using a recorded ffmpeg build and filter graph, channel
profile revision, input/output hashes, safe-area checks, audio loudness and
true-peak checks, fast-start packaging, and poster-frame metadata.

The current Seedance response contract and fixture expose no signed C2PA
manifest, so the Studio does not synthesize or claim one. When a live output
response supplies safe standard origin signals (`ETag`, `Content-Digest`,
`Digest`, or `Last-Modified`), the immutable custody marker preserves them as
explicitly unsigned provider-origin evidence. Deterministic byte-changing local
finishing persists an unsigned successor/ingredient derivative manifest with
the exact raw hash, delivery hash, and finishing-manifest hash. Registry
evidence separately records rights and authority.

## Nexartis seams

The loopback sidecar uses explicit local fixture effects. Cloudflare environments run in `live`
effects mode and never synthesize authority decisions, approval receipts, or RIC identifiers. Until
the authority, approvals, and team-asset protocol bindings are configured, those cloud operations
fail closed. This preserves a deployable control surface without manufacturing platform truth.

- Sentinel SDK owns authentication and fresh authority checks.
- Kraken SDK owns collaborative overlay state only.
- Published Receipts, Authority, and Trust contracts bind effects and evidence;
  generation admission embeds a validated Trust v1 event for the exact spec
  and revision digests.
- Owner Preferences shapes operator presentation without granting authority.
- The sidecar does not embed Cubicle Core or the local-mac host adapter. Its
  lifecycle is the repository-owned loopback supervisor; adopting a Cubicle
  host plan would require a real external coordinator rather than a health-only
  package import.
- The explicit option-choice contract is local and ABI-shaped. ABI Chat Core
  1.0.0 does not publish that picker primitive, so it is deliberately not a
  runtime dependency.
- RIC SDK registers approved masters and returns content/media DIDs.
- HLS Encoder is an optional downstream development canary command using the
  published SDK. It remains disabled and fails closed until every repository,
  bucket, HTTPS callback, token, and HMAC setting is explicitly configured.
  BroadcastCubi remains the downstream consumer, never Studio-authored truth.
- Agent Events records durable status transitions where the contract applies.

Only a component with a named authority or seam is a runtime dependency.

## Security and privacy

Provider keys never enter source, Wrangler vars, browser state, Dexie, Yjs,
SQLite project rows, logs, prompts, receipts, or example files. Local custody
uses an OS-backed secret handle. Development cloud custody uses an
environment-specific encrypted Worker secret after the platform admission
record is approved.

Provider-readable inputs use object-scoped, short-lived bearer capabilities.
They never expose bucket listing. Logs retain capability digests rather than
signed URLs. Downloads allowlist documented provider hosts, reject private and
link-local destinations, constrain redirects and byte counts, and stream
instead of buffering.

Generation, publication, collaboration admission, and deletion require a
fresh Sentinel authority check. Offline mode may edit drafts and annotations
only.

## Deployment topology

- `127.0.0.1:5176`: primary local sidecar
- `studio-dev.musicvideoshow.ai`: development UI and authenticated API
- `studio-assets-dev.musicvideoshow.ai`: signed single-object asset broker
- `studio-hooks-dev.musicvideoshow.ai`: reserved and disabled in v1
- `studio.musicvideoshow.ai`: reserved for a later production ceremony

Feature previews remain isolated from the production hostname.

## Truthful conformance

The product can be feature-complete for the bumper workflow while the shared
Nexartis signed/hermetic supervisor remains target architecture. The repository
must prove local install, start, stop, restart, diagnostics, upgrade, rollback,
uninstall, and work-in-progress preservation, but must not claim platform-wide
sealed-runtime compliance without the canonical host enforcement.
