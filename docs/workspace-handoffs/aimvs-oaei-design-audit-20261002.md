<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# AIMVS compilation operator surface — design audit and hardening

## Verified scope

This is a focused repair of the desktop compilation workspace, Director, shared button treatment and station shell on `fix/oaei-design-hardening`. The preceding repair PR 32 was independently merged while this audit was running; this follow-up starts from its updated `origin/dev` merge. It applies Nexartis Engineering Excellence (NEE) and Nexartis Design Excellence (NDE): show the outcome first, reveal configuration and evidence on demand, use consistent tokens, and distinguish measured state from a claim. A read-only design expert independently reviewed two implementation snapshots. This is not certification of every app station or the complete AgentOS identity contract.

## Repairs present

- Director defaults to a compact outcome view. Configuration moves to Details; request parameters and proposed actions move to Evidence. Unissued receipt fields are rejected rather than shown as approval evidence. HTTP failures, malformed replies, timeout and unmount abort cannot silently dispatch an action. Picker selection has one request path and is disabled while pending.
- Navigation and playback use a small monochrome SVG vocabulary with spoken labels. Station labels remain visible at narrow widths. Buttons have consistent tokens, keyboard focus and minimum touch targets. Runtime status says it was checked; it does not imply continuous monitoring. The Director's 111 raw color literals were removed, and 15 more were removed from the compilation workspace. The token ceiling is tightened only for this pass's components.
- Fake VU levels, ducking measurements, hardware claims and rendering-speed claims were removed. Preview failure remains visible with a reload control; transport stays paused when playback fails. Stale playback completions and rejections cannot change a newer source's transport state: both generation and element identity are fenced, source changes invalidate pending requests, and unmount pauses/cancels playback. The final expert pass also removed static hardware-success wording from explicit-demo feedback and planned transition details.
- The timeline has one keyboard handler, meaningful spoken position and Home/End/Shift navigation. Native dialogs contain focus, restore it on close and leave station/playback shortcuts inactive while open. Declining a station change through navigation, the logo or a shortcut preserves dirty draft edits; a pending draft operation also blocks departure.
- Weekly drafts no longer expose demo presets or ineffective branding/color controls. Their branding panel explains that baked-in source treatment is unchanged. The final expert recheck also found that chat proposals could reach demo-only logo/vignette/premiere mutations; those actions now refuse before mutation with an explicit unchanged-source explanation. Normalize displays actual configuration, not a claim of analyzed output. Export-plan inspection and copying do not execute final export or clear holds.

## Evidence on this desk

The final local foundation run covers lint, Svelte and Worker type checks, the design-token ratchet, 417 unit tests, 21 desktop tests, a production frontend build and fleet conformance. Browser QA passed 32 tests across desktop and mobile, including source failure, failed Director replies, single picker dispatch, unsaved station departure, timeline keys, dialog focus, normalization state, refused demo-only weekly branding actions, delayed playback settlement across source changes/unmount and axe checks with color contrast enabled for the default Director surface. This scoped automated accessibility evidence does not replace a native VoiceOver or full zoom audit.

Native QA used the running installed AIMVS app with this checkout's live frontend. Draft 1 source playback was started and paused at approximately 7.73 seconds. Revision 3 remained Saved and all eight holds remained visible. No order, credit, label, branding source, approval or export was changed by this pass. Existing five weekly drafts and their 41 source selections are retained. The earlier weekly-compilation handoff remains the source for database migration and source custody evidence.

## Remaining explicit gaps

- Showrunner intake's separate status/hardware chrome, emoji navigation, filter labeling and dialogs were not repaired or accessibility-qualified by this compilation pass. Other stations retain palette debt.
- Native VoiceOver, all zoom levels and the complete app-wide design/accessibility audit remain unperformed.
- A timeline monitor is source preview, not evidence that transitions or audio processing were rendered successfully.
- Creator, social, title, registry and exact-format clearance remain held. Three selected originals still need finishing inside AIMVS Media Studio; no identity-provider or OCME membership binding was fabricated.
- The workspace's global session gate could not query three unrelated fleet repositories. That measured coordination refusal was recorded; scoped signed Studio occupancy and path intents and direct PR reads succeeded. Native bounded reads were used after the installed memory read wrapper refused under resource pressure. Neither outage was concealed or diagnosed speculatively.

## Authority and recovery

The operator owns the repair work; this pass did not merge, deploy production, clear approval holds or export a broadcast master. After separately reading back the preceding merge, its occupancy was closed through the required closeout sequence and this follow-up was registered as signed Studio occupancy `01M3YAXV46MY3SGX65JYWN8RRQ`. A non-destructive checkpoint at `refs/checkpoints/aimvs-oaei-polish-20261002` preserves the initial polish snapshot before the fast-forward. Only this pass's source/test/token/handoff paths were claimed. Peer workspace and Ozzydev changes were left untouched. The app remains available for operator review.

## Deletion Dispositions

No source file or media file was deleted. In-place rewrites remove ineffective or unverifiable UI and replace it with measured status and contextual controls; playback, saved draft editing, hold evidence and read-only export-plan inspection remain available.

| Path                                                     | Disposition | Evidence                                                                                                                                                    |
| -------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/components/studio/AgentStudioCoPilot.svelte`    | rewrite     | Outcome/Details/Evidence retain draft controls and request evidence without duplicated picker dispatch or invented receipt/status claims.                   |
| `src/lib/components/studio/CompilationWorkspace.svelte`  | rewrite     | Accessible transport/dialogs and visible preview failures replace simulated meters and ineffective weekly controls; weekly sources and holds are unchanged. |
| `src/lib/components/studio/ShowrunnerMediaStudio.svelte` | rewrite     | Labeled compact stations and departure admission replace noisy chrome while preserving station routes and shortcuts.                                        |
| `src/lib/components/ui/Button.svelte`                    | rewrite     | Tokenized focusable variants retain the public button interface and loading state.                                                                          |
