# Media Studio v1 architecture

- Status: accepted target architecture
- Approved: 2026-08-31
- Mode: development; pull requests target `dev`
- Product: The AI Music Video Show Media Studio

## Outcome

The Studio is a local-first production sidecar that creates verified bumper
assets and hands approved masters to the existing Nexartis media rail. It is a
separate product from Showrunner, BroadcastCubi, Creator Cubi 2, Jade, and
Ozzy.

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
outbox. Yjs/Kraken synchronizes prompt and storyboard proposals, comments,
candidate selections, annotations, and presence. Neither is authoritative for
provider execution, approval, publishing, credentials, or media bytes.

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

Provider C2PA or equivalent origin signals are preserved. If a byte-changing
finish invalidates the original manifest, the Studio emits a successor
ingredient/derivative manifest. C2PA records history; Registry evidence records
rights and authority.

## Nexartis seams

- Sentinel SDK owns authentication and fresh authority checks.
- Kraken SDK owns collaborative overlay state only.
- Published Receipts, Authority, and Trust contracts bind effects and evidence.
- Owner Preferences shapes operator presentation without granting authority.
- Cubicle Core declares the sidecar specification without claiming the
  platform-wide sealed supervisor is already current.
- ABI Chat picker primitives present explicit spend, approval, and refusal
  decisions.
- RIC SDK registers approved masters and returns content/media DIDs.
- HLS Encoder and BroadcastCubi are downstream canary consumers.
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
