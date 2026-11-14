# AIMVS Media Studio 2.0 architecture

Status: current on the open PR [#44](https://github.com/Nexartis/musicvideoshow-media-studio/pull/44) branch (`feat/media-studio-refactor-train` → `dev`), 2026-11-14. The branch is the status pin; a fixed commit SHA goes stale between merges. AIMVS remains a partner proof environment. This repo is the Nexartis-operated workstation, not a portfolio SKU. Registry publish is refused (`registry_roundtrip_missing`) until a real RIC roundtrip exists. A local `did:webvh` string is not a DID. Desktop distribution is an unsigned local bundle until Developer ID notarization (macOS) or a Windows signer is present. Linux is script-only.

## Product decision

`musicvideoshow-media-studio` is the canonical AIMVS Media Studio. It already owns the creative project, generation, candidate, QC, approval-receipt, RIC handoff, local recovery, and collaboration boundaries. `nexartis-brand-labeler` is a donor prototype whose deterministic branding, template, finishing, intake, and review capabilities migrate here before that repository is retired.

## Product loop

The Studio follows one durable loop: observe a locally recoverable project, plan its generation and finishing profile, act through idempotent generation/finishing jobs, reconcile measured QC and human approval, then hand an immutable approved master to RIC. A reload or sidecar restart resumes the journal; it never resubmits an uncertain effect.

## Boundaries

- The SvelteKit Studio owns authoring, collaboration, review, and operator decisions.
- The generation Worker owns provider admission, spend fencing, custody, and polling.
- The quality service owns decode inspection and deterministic finishing execution.
- Sidecars are supervised adapters behind explicit health and capability contracts. Vendor names remain configuration, never domain seams.
- RIC receives only an approved, measured, content-addressed delivery artifact plus receipts.

## Convergence map

| Donor capability                                                   | Canonical destination                                     |
| ------------------------------------------------------------------ | --------------------------------------------------------- |
| Overlay/template model, typography, safe areas, keyframes, filters | `src/lib/finishing` and the Studio finishing workspace    |
| Deterministic ffmpeg graph and native/wasm engine selection        | quality service finishing adapter                         |
| Watched folders and Showrunner intake                              | project intake adapter                                    |
| Append-only review decisions and revision lineage                  | existing candidate review plus receipt ledger             |
| Batch queue, progress, crash recovery                              | existing durable outbox/workflow with finishing job kinds |

`nexartis-brand-labeler` is archived. Donor drag geometry and editable fades are operator-authored on the finishing preview. Full typography is not claimed parity: per-line styles and text case remain unmigrated.

## Agent OS and Cubicle 2.0 alignment

Project identity, authority, desired state, observations, effects, and receipts stay explicit. The UI remains outcome-first while machine details live behind inspectable evidence. The quality sidecar publishes one manifest/health contract so Cubicle 2.0 can supervise it as one of many protocol-compatible sidecars. Platform-wide trust and replay remain Ozzy/Agent OS responsibilities; the product emits compatible evidence without claiming to enforce the fleet.

## MCP boundary

The product MCP server is a typed adapter over the existing Studio control plane. It may create idempotent creative projects and read durable job evidence without owning a parallel database. Every tool response, including a refusal, binds the exact source commit; standard SDK-owned MCP negotiation and discovery frames are not execution evidence. Review, receipt, and master-publication operations remain registered but fail closed until the live Sentinel authority and RIC ports are explicitly composed; a fixture or seeded row is never presented as production evidence.

Compilation rendering is an installed local production adapter when, and only when, the operator configures at least one absolute intake root. Each requested source must be a regular file inside those roots. The renderer normalizes every segment to a deterministic output frame, applies operator-authored labels, supports a per-boundary transition choice and duration, crossfades audio, writes into an isolated work directory, verifies non-empty output, records the canonical render plan, and atomically promotes the artifact. The stable compilation identity is bound to that plan across process restarts; a changed plan under the same identity refuses.

## End-to-end MCP production lane

The cross-product workflow is one saga with authority-preserving ports:

1. Showrunner MCP selects assignments, resolves exact-site distribution, and downloads source videos into a configured Studio intake root.
2. Media Studio MCP admits the sources, creates the creative project, applies the approved finishing/branding profile, and renders the Operator's composition. Segment order, labels, transition type, and transition duration are explicit creative inputs rather than autonomous defaults hidden from the Operator.
3. Studio QC measures the final rendered bytes. Human or delegated creative approval binds the immutable digest.
4. Studio publishes only that approved digest through RIC. It never writes Registry or Showrunner storage directly.
5. Showrunner MCP creates or updates the playlist record, attaches the registered branded/compilation media, records the broadcaster share, and performs broadcast handoff.

The orchestration layer may call both MCP surfaces, but it does not become a third source of product truth. Studio remains authoritative for creative state and artifacts; RIC/Registry for media identity; Showrunner for team assignments, programming, playlists, and broadcaster workflow. Every mutation is idempotent and every unavailable live authority produces a named refusal.
