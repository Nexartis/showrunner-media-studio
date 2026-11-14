<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Media Studio QA round — 2026-11-13

> **HISTORICAL BASELINE — SUPERSEDED 2026-11-14.** The counts and verdicts in
> this record were measured during that round and are kept as history. They are
> **not current state**. The current measured baseline and the remaining gaps
> live in [studio-independent-audit-2026-11-14.md](studio-independent-audit-2026-11-14.md).

Scope: the whole app after the refactor train, not just the three decomposed
components. Three independent audit lanes (CSS fidelity, remaining-component
defects, route/MCP contract), a live station sweep in Chromium (9 stations at
1400 px, 3 at 390 px, axe on every station), and the full gate suite.

## Verdict

**One P0, one runtime blocker, 22 P1 defects found and fixed.** All 9 stations
and the 3 mobile views are now axe-clean with no horizontal overflow. Full gate
suite green.

## P0 / runtime blocker

1. **`/api/compilation/render` had no caller guard** — a mutating route that
   creates directories, runs ffmpeg and writes artifacts was reachable by any
   loopback process. Guarded on POST and GET.
2. **Render and finalize could never succeed.** `showrunner-uploads` is added
   to the media roots but does not exist, and the render port canonicalized
   every root with `realpathSync` → `ENOENT` before ffmpeg. The earlier 20→32
   identity fix was necessary but not sufficient; this was the second failure
   behind the same 500. Roots now canonicalize tolerantly (realpath when
   present, absolute otherwise) with a regression test that constructs the port
   against a missing root and still refuses an out-of-root source.

## P1 (fixed)

**Routes**

- `compilation/render` leaked absolute `outputPath` and raw error text; returns
  `artifactUri` and a classified `render_failed` only.
- `compilation/stream` unguarded, `process.cwd()` outside the try, 500 with a
  reason string.
- `agent/chat` unguarded, no body validation; `{"message":123}` and malformed
  JSON returned 500 with internals. Now guarded, zod-validated, 400
  `chat_request_invalid`.
- `branding/validate` accepted malformed JSON as 200 and returned the absolute
  intake root.
- `branding/review` PUT passed a raw body to the service (`{}` surfaced Node
  internal text) and GET leaked absolute paths.
- `branding/rebrand` job records exposed absolute manifest/outDir/results/log
  paths.
- `final-wheel/latest` spread the record and added absolute artifact paths;
  now a whitelisted projection.
- `canaries/hls` returned `500 {"message":"Internal Error"}` on malformed JSON.
- `health` claimed `videotoolbox` on every darwin host without probing; now
  `unknown` unless a probe succeeds.
- `showrunner/command` returned `ok:true` beside `code:"showrunner_auth_required"`;
  the not-connected state is explicit.

**Integrity / MCP**

- Branding approval was described as requiring completed SIGNAL validation but
  never checked `researchStatus`; now enforced on save and re-asserted when a
  rebrand job starts.
- `media_asset_analyze` probed any absolute path (`void sourceRoots`); now
  media-root contained and classified.
- `c2pa_manifest_build` read any `filePath`; now contained.
- MCP `draft`/`finalReview` were `z.unknown()` (emitted schema `{}`, invalid
  input became `internal_error`); real shapes declared and classified.
- Capabilities map omitted `media_capabilities_get`; a parity guard now asserts
  registered (29) == declared.
- The finalize handoff guidance names the external Showrunner MCP tools, which
  were verified to exist in `musicvideoshow-ai/mcp/showrunner-mcp`; wording now
  says they are the Showrunner operator's step, not tools of this server.

**UI correctness**

- `FinishingWorkspace.addKeyframe` wrote `overlay.x ?? 0.5` instead of the
  resolved anchor position and deduped with a different tolerance → anchored
  overlays jumped to center.
- Showrunner "Analyze Technical Quality" returned hardcoded 1920×1080/24 fps/
  48 kHz/`broadcastReady:true` after a timer. Removed; the build now reports
  `technical_probe_unavailable` and never invents measurements.
- Showrunner `finalizeUpload` inserted a fabricated intake row with a hardcoded
  `/Users/aimvc-base-station/...` path and toasted admission without persisting.
  Removed; `intake_record_not_created` is shown instead.
- `queueDownloadFromPreview` marked a download completed with invented bytes;
  now `pending` until a real transfer.
- `ShowrunnerSettings` native macOS toggles were localStorage-only and "Refresh
  Dock Icon" was a toast. Disabled with an explicit unavailable note (no desktop
  bridge exists), and "saved" now requires a verified read-back.
- `BrandingReview` silently discarded unsaved edits on refresh/validate, and the
  2 s poll could resolve out of order. Dirty guard + await-chained polling.
- `AgentStudioCoPilot` layer-3 receipt/KYM UI was unreachable because the client
  schema dropped `requestId`/`kymIdentity` and pinned status to `proposed`.
- `ReviewQueue` could show notes for one candidate while posting to another
  after the poll replaced the list.
- Showrunner modals had dead Escape (keydown swallowed) and no focus trap; both
  are native `<dialog>` with `openModal` now.

**A11y (axe-measured, before → after)**

- Command 26 contrast nodes + 7 unnamed selects → 0 / 0.
- Settings 6 unlabeled inputs + 4 unnamed selects → 0 / 0.
- Intake/Downloads 9–10 contrast nodes each → 0.
- Compilation missing `h1` and invalid heading order → 0.
- Studio 1 contrast node → 0.
- Unnamed controls across all stations: 0.

**CSS fidelity (refactor fallout)**

- Reduced-motion block no longer reached the 21 extracted children (scope loss).
- `:global(.launch-button)` was unanchored app-wide with `!important` overrides.
- An inert `panel` token in the launch panel.
- Orphan `.block-sub` / `.master-title` tokens.
- Stale `outputPath` consumer after the render contract change.

## Residuals (honest, not defects)

- A saved local draft references `~/Downloads/This Weeks Show/…`, outside the
  configured media roots; the monitor says "Source unavailable" and the stream
  route refuses with 404. That is correct containment — the intake root is
  operator configuration.
- External credential gates: a live Showrunner session and RIC upload
  credentials.
- Showrunner fixtures remain preview data and are now explicitly labeled; no
  fixture claims a completed transfer or a measured probe.

## Final gate

```text
pnpm run check                     0 errors, 0 warnings
pnpm run lint                      clean
node scripts/design-token-gate.mjs 0 raw hex (70 files pinned) + boot-splash drift check, clean
pnpm run test:unit                 84 files / 493 tests
pnpm run test:mcp                  28/28 (35 tools)
pnpm run test:worker               36/36
pnpm run test:desktop              21 passed
pnpm exec playwright test          46 passed, 2 skipped
pnpm run build                     pass
pnpm run test:fleet-conformance    PASS
pnpm run security:audit            exit 0 (no high)
pnpm run security:secrets          PASS
node scripts/license-gate.mjs      510 tracked / 0 uncovered
axe station sweep                  9 desktop + 3 mobile, 0 violations, 0 overflow
```

Screenshots: `_WORKSPACE-DOCS/qa-sweep-*-desktop.png`, `qa-sweep-*-mobile.png`,
`qa-home-2026-11-13.png`, `qa-compilation-2026-11-13.png`.

## Post-fix regression found by running the shipped harnesses

Both real-render harnesses were re-run end to end after the containment fixes:

- `pnpm run test:mcp:flow` failed with `media_source_outside_roots` for its own
  fixture directory: `scripts/test-mcp-compilation-flow.mjs` built the MCP
  application without `sourceRoots`/`artifactRoot`, so it had only been passing
  because `safeSourcePath` was a no-op. Wiring the boundary fixed the harness
  and it now completes a **32.0 s 1920×1080 h264/aac master** through the real
  renderer.
- `scripts/run-showrunner-automation.mjs` had the same omission; wired and
  re-run, producing a verified **1080×1920 (9:16) master** with SHA-256.

Both are proof that the render path works with a real ffmpeg, which the mocked
e2e cannot show.
