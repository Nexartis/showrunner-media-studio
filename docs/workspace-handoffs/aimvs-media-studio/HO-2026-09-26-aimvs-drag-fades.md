# HO — 2026-09-26 — aimvs-drag-fades

> Stacked, send-only. Donor drag geometry and editable fades are on the open PR from this handover. Do not merge your own PR. Notarization, RIC, ABR, CRDT, and Kokoro stay deferred. Full typography is not claimed parity.

```json
{
  "schemaVersion": "ho-resumable/v1",
  "session_id": "Tonys-MacBook-Pro-2-20260926-aimvs-drag-fades-20260906-DEVOPS-4a5d19921-n2520b0f9",
  "workstream": "aimvs-drag-fades",
  "parent": {
    "path": "docs/workspace-handoffs/aimvs-media-studio/HO-2026-09-26-aimvs-h2-typography.md",
    "sha": "c2df2a1"
  },
  "tasks": [
    {
      "id": "T7",
      "name": "Donor drag geometry and editable fades",
      "status": "VERIFIED",
      "evidence": "src/lib/finishing/preview-geometry.ts. Pointer drag and arrow keys write a 0..1 center point. Fade in/out are operator fields. Preview opacity follows the fade. tests/unit/preview-geometry.test.ts.",
      "blocked_reason": null
    },
    {
      "id": "T6b",
      "name": "Roadmap honesty for M-NLE-09",
      "status": "VERIFIED",
      "evidence": "Status stays ACTIVE. Per-line styles and text case are not migrated.",
      "blocked_reason": null
    },
    {
      "id": "T4",
      "name": "macOS notarize and Windows sign",
      "status": "BLOCKED",
      "evidence": "No Developer ID or Windows signer on this desk.",
      "blocked_reason": "Do not claim notarized."
    },
    {
      "id": "T5",
      "name": "H3-H4 RIC, ABR, CRDT timeline, Kokoro",
      "status": "PENDING",
      "evidence": "Still deferred.",
      "blocked_reason": null
    }
  ],
  "next": [
    "Join the open PR. Do not open a second PR to dev. Do not merge.",
    "Do not claim typography parity. Per-line styles and text case are still unmigrated.",
    "Do not start notarization, RIC, ABR, CRDT, or Kokoro."
  ]
}
```

## 0. Pickup

```text
Cubicle pickup — aimvs-drag-fades — handoff musicvideoshow-media-studio
Repo:   Nexartis/musicvideoshow-media-studio   Branch: trinity/aimvs-drag-fades   (next PR to dev — send-only; #27 merged)
Handoff doc: docs/workspace-handoffs/aimvs-media-studio/HO-2026-09-26-aimvs-drag-fades.md

You are a contributor or the lead of that PR. Never steal a live foreign lead. Never merge. Never open a second PR to dev.
```

## What shipped

- Pointer drag on the finishing preview writes a center point in 0..1. Arrow keys nudge the same point. If keyframes exist, the playhead frame is replaced.
- Fade in and fade out are number fields. Preview opacity follows them. The native graph already consumed those fields.
- Changing the anchor clears an explicit point so the anchor select is not a lie.

## What is not true

M-NLE-09 stays `ACTIVE`. Per-line styles and text case are not migrated. Registry publish stays `registry_roundtrip_missing`. Desktop distribution stays an unsigned local bundle.
