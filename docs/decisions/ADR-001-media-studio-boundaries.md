# ADR-001: Media Studio product and authority boundaries

- Status: accepted
- Date: 2026-08-31

## Decision

Create `Nexartis/musicvideoshow-media-studio` as a separate local-first
CubiCube sidecar. Version 1 is the complete bumper-generation and approval
workflow for The AI Music Video Channel.

Use BroadcastCubi as a selective conventions donor, not as a repository fork.
Use one provider-neutral generation core with a Seedance 2.5 adapter. Use one
domain contract with local and Cloudflare host adapters.

The Studio's final authoritative platform action is RIC registration of an
approved, verified master. Showrunner owns curation and programming; Registry
owns canonical content and broadcast facts; BroadcastCubi owns channel
presentation and its rebuildable projections.

Integrate every Nexartis component that has a named authority or seam. Do not
accumulate unrelated dependencies to simulate platform completeness.

## Consequences

- Long-running provider work is durable and retry-aware rather than tied to an
  HTTP request.
- Local creative work remains recoverable while paid effects require fresh
  online authority.
- Generated media cannot become programming without explicit QC and human
  approval.
- Provider-specific concepts cannot leak into core routes or type names.
- The product cannot claim production activation or platform-wide sealed
  runtime compliance from a development sidecar build.

## Independent review

Independent product, architecture, and engineering reviews approved this
direction before implementation. Each rejected a wholesale BroadcastCubi fork,
automatic publication, literal dependency accumulation, and any claim that raw
provider output is already a broadcast master.
