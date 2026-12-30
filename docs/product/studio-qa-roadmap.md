<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->
# Showrunner Studio QA roadmap · 30 December 2026

## Next release

| Priority | Workflow | Evidence required |
|---|---|---|
| P0 | Correct a credit in Show Compiler while an agent edits the same record. | Both actors read the same revision. The first edit wins. A stale set, clear or macro must fail without refreshing the UI as if it succeeded. Reload, compare, then explicitly resubmit. |
| P0 | Hand off a private master from Creator v2 to Showrunner v2. | Match tenant, content DID, media DID, master digest, rights and split revision. Quarantine missing or conflicting fields. Keep local notes separate from registry truth. |
| P1 | Preview a content-only submission. | Check private library, compiler and analysis against an authenticated byte-range fixture. Never send a tenant credential to a different origin. Verify revoked access and missing media. |
| P1 | Recover a draft and render after interruption. | Keep cue order, captions, credits and source hashes. Require the current revision and digest at render. Compare the delivered bytes and distinguish queued, delivered and aired. |
| P1 | Inspect an exact show cut in SIGNAL. | A changed source or edit invalidates the old claim. Unknown airing history remains unknown. Compare UI, MCP and the saved receipt after restart. |

## Operator and Agent OS parity

Use the same inputs through the station and the agent tool. Compare the proposed changes, confirmation, error class, saved revision and receipt after reload. Keep the operator’s ability to stop work available throughout. Test Observe, Co-Drive and Autopilot separately. A tool listing proves discoverability only.

The live schema check in `e2e/aimvs-oaei-workflow.spec.ts` covers the compiler catalog. Its editor fixture simulates writes. The engine regression in `tests/unit/agent-metadata-revision.test.ts` must exercise competing edits. A connected release still needs controlled-site delivery and owner-side airing evidence.

Track repeated metadata entry, interventions per failed job and time from selection to a playable preview. Reuse the approved data where allowed and focus recovery on the conflicting field. Never infer permission from a previous cut.
