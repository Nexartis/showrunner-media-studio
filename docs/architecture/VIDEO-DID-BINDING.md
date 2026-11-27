# Video DID binding (Media Studio integration)

- **Date:** 2026-11-26
- **Contract owner:** `Nexartis/ocmeregistry-com` — `docs/adr/ADR-2026-11-26-video-did-binding.md`
  and `src/lib/services/did/video-did-binding.ts`
- **Status:** landed on `feat/media-studio-refactor-train` (PR #44)

## What this guarantees

Every rendered DJ Set is bound to ONE document at the moment its bytes are
known. The document binds the content DID + creator DID (when known), the exact
sha256, title/artist/label/duration, provenance, and the split-sheet allocations
(percent + Registry integer shares).

The acceptance rule is: **delivery refuses when the DID binding, the artifact
bytes, the split sheet and the draft revision disagree.** There is no path where
the upload succeeds while those four surfaces describe different bytes.

## Where it lives

| Concern | File |
| --- | --- |
| Contract twin (`ocme-video-did-binding/v1`) | `src/lib/did/video-did-binding.ts` |
| Durable record store | `src/lib/did/video-did-binding-store.ts` |
| Delivery gate | `src/lib/server/showrunner-delivery/did-gate.ts` |
| Generation at render finalize | `src/routes/api/local/dj-mix/render/+server.ts` |
| Generation + verification at delivery | `src/lib/server/showrunner-delivery/dj-sets-delivery.ts`, `src/routes/api/local/dj-mix/deliver/+server.ts` |
| Split-sheet export signature | `src/routes/api/local/dj-mix/split-sheet/+server.ts` |

## Lifecycle

1. **Render finalize** — `renderNativeDjMix` returns `artifact.sha256`; the gate
   builds a record from the compiled split sheet and persists it under
   `<artifactRoot>/did-bindings/<sha256>.json`. An unresolved split sheet has no
   allocations, so no record is written and the response says `pending_split`.
2. **Delivery** — the gate loads the record by artifact digest (or creates it),
   then re-verifies sha256, split signature, revision and digest **before** the
   Showrunner port is consulted. Any mismatch throws a classified
   `VideoDidBindingError`.
3. **Binding** — when `contentDid` and `creatorDid` are known they are bound;
   a previously `pending` record is rebound as a revision bump (never an
   in-place edit). The Registry sync route accepts only bound content DID
   documents.
4. **Registry sync** — `POST /service-binding/did/video-binding` on the registry
   persists the binding revision-fenced and returns a readback proof, verifying
   it against the Registry's content/media/split-sheet rows.

## Refusals that block an upload

`did_doc_missing`, `did_doc_invalid`, `did_doc_sha_mismatch`,
`did_doc_split_mismatch`, `did_doc_stale_revision`, `did_doc_digest_mismatch`,
`did_doc_creator_mismatch`, `did_doc_identity_mismatch`,
`did_doc_duration_mismatch`, `did_doc_unbound`.

## Twin rule

The canonical digest and the golden fixture
(`sha256:0fc6ceb1f94b0d1cd133f31fc140069fc58d257b3b3317296ca94b04b8ced268`) are
identical in both repos. A change to the contract must land in the owner and the
twin in the same wave; the golden test fails otherwise.
