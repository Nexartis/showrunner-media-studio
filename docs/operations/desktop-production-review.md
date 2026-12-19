<!-- SPDX-License-Identifier: MIT -->
# Desktop production and director review

## Navigation map

### Home

Option+0 opens this section. Return to your production desk. Watch the tour, see the last intake check and reopen a saved running order.

- Production home at `/`
- Director review at the linked private viewer

### Inbox & Sync

Option+1 opens this section. Preview submissions or import a cleared file. Filter by source, tag and review status before choosing what to download.

- Submissions at `/?station=inbox&tab=submissions`
- Downloads at `/?station=inbox&tab=downloads`
- Ingest at `/?station=inbox&tab=ingest`

### Brand & Label

Option+2 opens this section. Confirm the creator, platform and handle. Keep conflicting credits on hold. Needs review includes pending labels and corrections. Filter by Corrections to revisit a credit or by Awaiting render to find open labels without a copy. Rendering a correction keeps its flag for the reviewer.

- Label review at `/?station=branding`

### Show Compiler

Option+3 opens this section. Open a saved show, order the cues, add optional breaks and check candidate clips. The QC player can compare the order with a render.

- Running Order at `/?station=compiler&tab=order`
- AI Bumper at `/?station=compiler&tab=bumper`
- Clip Review at `/?station=compiler&tab=review`
- QC Player at `/show-compiler/player`

### Master & Deliver

Option+4 opens this section. Review the master and check splits. A human sign-off is still required before any authorized handoff. Nothing here schedules a broadcast.

- Final Review at `/?station=master&tab=final-review`
- Split Sheets at `/?station=master&tab=splitsheets`
- Broadcast & Sync at `/?station=master&tab=wheels`

### Research & SIGNAL

Option+5 opens this section. Look up creator evidence when a credit is unclear. Return to the label queue or use the separate editorial tools for an issue.

- Research at `/?station=signal&tab=research`
- Composer at `/?station=signal&tab=composer`
- Flipper at `/?station=signal&tab=flipper`

### Settings

Option+6 opens this section. Manage the hourly check, review storage and inspect connected services. Download sync and the hourly check have separate controls.

- General & Account at `/?station=settings&tab=general`
- Automation at `/?station=settings&tab=automation`
- Storage & NAS at `/?station=settings&tab=storage`
- API Keychain at `/?station=settings&tab=providers`
- Agent OS & MCP at `/?station=settings&tab=agent`
- Runtime at `/?station=settings&tab=runtime`

The project editor at `/?project=…` retains finishing tools. DJ Mix and its motion editor stay available by deep link. The QC player can return to the selected compilation. Account verification, OAuth consent and pairing remain separate. A live show and a legacy draft are different records. Home checks both sources and never infers approval from the presence of a file.

Inbox Overview, `?station=home` and the former Command overview all resolve to Home. Seven route files keep compatibility with old addresses through the same redirect helper. The two retired navigation implementations were unused. The app keeps one shared workspace header and one sidebar, with a keyboard-accessible command palette.

## Hourly intake on a linked Mac

The worker belongs to the Codex conversation that handles internal arrivals. The desktop controls configure that worker. This repository does not provision a conversation, media account or schedule on other machines.

The local API `/api/local/intake/automation` resolves the settings directory from the desktop control-plane database. A prelinked `director-intake.json` stores two booleans, `enabled` and `brandAimv`. A same-origin JSON POST updates only those keys atomically. Settings remain unavailable on unlinked installations. The worker must read the file before scanning, before applying changes and again before label or render work. When paused it returns quietly. Active jobs can finish. General download sync is independent.

The private worker records `checkedAt`, `arrivals`, `awaiting`, `worksheet`, `branded` and `ocme` in `director-intake-status.json` after successful verification. This receipt has no creator names, tokens or media paths. Settings indicates a check overdue after 90 minutes. The director review link uses the existing loopback viewer on port 54866.

Only verified AIMV-only arrivals can receive branded copies in this task. An OCME tag takes precedence over a share. Keep missing or conflicting attribution on hold. A linked desktop suppresses the background sync engine’s broad auto-brand and auto-upload flags even when the check is paused. The task does not grant publication, approval, broadcast scheduling or delivery permissions.

### Label review safeguards

Home links directly to the current branded copies and to the original OCME previews. When the last check found no new arrivals, Open review takes the director to the branded list. The desktop queue can also include older submissions from other shows.

The linked desktop reads the protected source hashes in `director-preview-only.json` and checks origin, tags and deletion status on each scan. An OCME copy excludes all matching originals from label review, including duplicates with missing tags. A malformed file blocks label changes until the worker refreshes it. A confirmed audio-only master stays out of video review even if it has an MP4 filename. Silent videos and unreadable files stay visible for inspection.

Studio reuses successful video dimensions, codecs and duration alongside the inventory hash when the file size and modification time still match. It reads current source metadata and tags on every scan. A slow mount check gets one fresh attempt to verify the workspace and its identity. If storage remains unavailable, reconnect the selected volume in Settings.

## Tour and source material

The locally bundled tour is silent. It uses synthetic demo panels and an original computer-generated ident. The 12-second decorative loop has a still fallback. The 24-second tour loads on request, includes captions in its artwork, and has six chapter controls and a separate text walkthrough.

To regenerate the video assets with the repository dependencies, Clang and FFmpeg installed, run the following from the repository root. Use a separate temporary working directory for the intermediate ident.

```sh
temp_dir="$(mktemp -d)"
clang++ -std=c++17 -O3 -ffast-math scripts/ident.cpp -o "$temp_dir/wave"
"$temp_dir/wave" 20 288 | ffmpeg -loglevel error -f rawvideo -r 24 -s 1600x900 -pix_fmt rgb24 -i - -an -pix_fmt yuv420p -c:v libx264 -crf 16 -preset fast -movflags +faststart "$temp_dir/loop.mp4"
ffmpeg -loglevel error -i "$temp_dir/loop.mp4" -frames:v 1 -q:v 1 -y static/assets/studio-field.jpg
ffmpeg -loglevel error -i "$temp_dir/loop.mp4" -an -vf scale=1280:720 -pix_fmt yuv420p -c:v libx264 -crf 20 -preset fast -movflags +faststart -y static/assets/studio-field.mp4
node scripts/studio-tour.mjs "$temp_dir/loop.mp4"
```

## Design research

- **Mac navigation.** The interface separates production and editorial tools, keeps labels visible on wide screens and preserves each operator’s saved sidebar choice. [Apple Human Interface Guidelines · Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)
- **Library search.** The slash key focuses the Inbox search. Selecting a tag searches for it. Source, genre and review status can narrow the results together, with a single reset. [Apple WWDC26 · Design intuitive search experiences](https://developer.apple.com/videos/play/wwdc2026/292/)
- **Editorial workflow.** The list keeps the video and its creator together. Search and filters stay in the workspace so reviewing a smaller set takes fewer steps. [Apple · Find clips and projects in Final Cut Pro](https://support.apple.com/en-by/guide/final-cut-pro/ver65764b45/12.4/mac/26.6)
- **Keyboard access.** In tab strips, arrows, Home and End move focus. Enter or Space opens a view. This avoids triggering network or storage work on every keystroke. [W3C · Tabs pattern](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)
- **Focus and orientation.** The interface includes station titles, a skip control and an announcement when the active workspace changes. Normal editing shortcuts stay available in text fields. [SvelteKit · Accessibility](https://svelte.dev/docs/kit/accessibility)
- **Playback.** The background pauses offscreen and behind the tour. A poster remains if WebKit blocks playback. Reduced motion starts with a still, and the tour has a readable walkthrough. [WebKit · Auto-play on macOS](https://webkit.org/blog/7734/auto-play-policy-changes-for-macos/)
- **Smaller windows.** Focused tabs scroll into view. The tour adjusts to the available height to keep its close and navigation controls visible. [W3C · Focus not obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum)

## Regression coverage

The desktop view map checks all station tabs and four support windows. The home tests cover legacy routes, saved-show selection, keyboard focus, compact mode, chapter navigation, 720p controls and policy persistence. The director and autopilot unit tests cover unlinked and invalid settings, paused operation and bulk-render suppression. Use a disposable local database for interface testing.
