<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Showrunner Media Studio · Product & Engineering Roadmap Review Board

> **WITHDRAWN — 2026-11-14. HISTORICAL DOCUMENT. NOT A PLAN OF RECORD.**
>
> This document is retained as history only. It was withdrawn because it
> described a `RoadmapReviewBoard` surface that **does not exist in this
> repository** (no component, route, export, or test), and because it counted
> **16 MCP tools** when `mcp/protocol.ts` registers **35**. It also marked
> horizons `ACTIVE`, `PLANNED`, and `RESEARCH` as if they were live work; they
> are not tracked here and are not an execution commitment.
>
> Nothing in this file is a current claim, a committed milestone, or a landing
> plan. Current state lives in
> [api-surface.md](../architecture/api-surface.md),
> [media-studio-2.0.md](../architecture/media-studio-2.0.md), and
> [the independent audit](../delivery/studio-independent-audit-2026-11-14.md).

**Status:** WITHDRAWN (was "approved & live" when written; that was wrong)
**Historical snapshot:** 2026-09-24
**Withdrawn:** 2026-11-14
**Show:** The AI Music Video Show (AIMVS) / AI Music Video Show, LLC
**Parent / Infrastructure:** Nexartis LLC / Open Commercial Media Ecosystem (OCME)

---

## 1. Executive Summary & Architectural Positioning

The AI Music Video Show (AIMVS) operates on the core thesis:

> _"Human DJs Meet AI VJs · If MTV Launched in 2025 · Curated Signal, No Endless Scroll."_

**Showrunner Media Studio** (`showrunner-media-studio`) is the flagship broadcast master workstation designed for showrunners, executive producers, and automated generative agents. It bridges local-first Apple Silicon hardware rendering with Cloudflare Workers / D1 / KV / R2 edge distribution, verifiable W3C `did:webvh` split sheets, Model Context Protocol (MCP) production tools, and the Operator Experience Interface (OAEI) via ABI Chat.

---

## 2. Multi-Horizon Architecture & Milestone Matrix

> The horizon and status labels below are the author's **2026-09-24** labels.
> They were not re-verified and are not current state. Do not read `SHIPPED`,
> `ACTIVE`, `PLANNED`, or `RESEARCH` in this file as an engineering claim.

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│                   SHOWRUNNER MEDIA STUDIO ROADMAP HORIZONS                       │
├─────────────────────┬──────────────────────┬──────────────────┬──────────────────┤
│    HORIZON 1: NOW   │   HORIZON 2: NEAR    │  HORIZON 3: NEXT │ HORIZON 4: FRNT  │
│  (Shipped Baseline) │ (Active Polish & OS) │ (Edge & Cloud)   │ (Autonomous Net) │
├─────────────────────┼──────────────────────┼──────────────────┼──────────────────┤
│ • Studio Rebrand    │ • Agent OS Co-Pilot  │ • Edge CRDT DOs  │ • 24/7 Linear    │
│ • Deno Desktop App  │ • EBU R128 Audio DSP │ • HLS ABR Stream │   Programming    │
│ • VideoToolbox M4   │ • 48-Font Typography │ • Kokoro MLX VJ  │ • Autonomous RIC │
│ • MCP Production    │ • 9:16 Social Reframe│ • R2 Multi-part  │   Settlements    │
│ • Multi-Track NLE   │ • Automated Local QC │ • Live Collab    │ • Multi-Restream │
│ • Publish refused   │ • Signed install gap │ • Voiceover Duck │ • Sponsor Dynamic│
└─────────────────────┴──────────────────────┴──────────────────┴──────────────────┘
```

### Horizon 1 · Now (historical labels only)

| Milestone Code | Milestone Title                                                                                                   | Domain     | Status         | Verification & Evidence                                                                                                                    |
| :------------- | :---------------------------------------------------------------------------------------------------------------- | :--------- | :------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| **M-BRD-01**   | Showrunner Media Studio Rebranding & AIMVS Broadcast Core                                                         | Desktop    | `SHIPPED`      | `pnpm run check && pnpm run build` (`rc-06G8MAAJC82C01B6JZY034FM7R`)                                                                       |
| **M-DSK-02**   | macOS Deno Desktop local bundle only. Not notarized, not auto-updating                                            | Desktop    | `LOCAL_BUNDLE` | `pnpm run test:desktop`. No codesign or stapler evidence                                                                                   |
| **M-NLE-03**   | Apple Silicon VideoToolbox Hardware Acceleration (H.264 & ProRes)                                                 | NLE Engine | `SHIPPED`      | `pnpm vitest run tests/unit/mcp-native-compilation-render.test.ts`                                                                         |
| **M-MCP-04**   | Production Model Context Protocol (MCP) Server Suite (35 tools; this row originally said 16). Publish stays human | Agent OS   | `HISTORICAL`   | `mcp/protocol.ts` `defineTool` count = 35, asserted by `tests/unit/mcp-media-studio.test.ts`. Publish returns `registry_roundtrip_missing` |
| **M-NLE-05**   | Multi-Track NLE Timeline with Dynamic Transition Shaders                                                          | NLE Engine | `SHIPPED`      | `pnpm vitest run tests/unit/compilation-routes.test.ts`                                                                                    |
| **M-ROY-06**   | W3C `did:webvh` split sheets                                                                                      | Royalties  | `REFUSED`      | PR #22. A `did:webvh` requires a published `did.jsonl`. Local mint is not a DID                                                            |

---

### Horizon 2 · Near (historical labels only — nothing here is tracked work)

| Milestone Code | Milestone Title                                               | Domain     | Status       | Key Deliverables & Goals                                                                                                                                                                                                                |
| :------------- | :------------------------------------------------------------ | :--------- | :----------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M-AGT-07**   | Agent OS Director Co-Pilot (ABI Chat SDK Real-Time Canvas)    | Agent OS   | `HISTORICAL` | Bidirectional canvas steering, batched pickers, voice DSP controls, timeline seek & clip triggers                                                                                                                                       |
| **M-NLE-08**   | Broadcast Audio DSP: EBU R128 & ITU-R BS.1770-4 Normalization | NLE Engine | `SHIPPED`    | `-14.0 LUFS` online streaming / `-23.0 LUFS` EBU R128 TV, sidechain ducking (-14dB to -18dB)                                                                                                                                            |
| **M-NLE-09**   | 48-Font Typographical Suite & Broadcast Premiere Badges       | NLE Engine | `HISTORICAL` | 12 families / 48 style files digest-pinned (#25). Pointer drag writes a 0..1 center point. Fade in/out are operator fields and the preview opacity follows them. Per-line styles and text case are not migrated. Not typography parity. |
| **M-NLE-10**   | Multi-Aspect Social Re-Framing (9:16 Vertical & 1:1 Square)   | NLE Engine | `SHIPPED`    | Center-cut action safe overlays, dynamic 1080x1920 & 1080x1080 export for TikTok / Reels / Shorts                                                                                                                                       |
| **M-DSK-11**   | Automated Local Intake QC & Rights Attribution Verification   | Desktop    | `SHIPPED`    | Watched folder intake daemon, ffprobe media inspection, SHA-256 integrity verification                                                                                                                                                  |
| **M-AUT-12**   | Showrunner Automated Workflow Suite & E2E Verification        | Automation | `SHIPPED`    | 1-Click packaging, team auto-distribution, batch download queue, Playwright E2E coverage                                                                                                                                                |

---

### Horizon 3 · Next (Distributed Edge & Cloudflare Platform)

| Milestone Code | Milestone Title                                                 | Domain   | Status    | Key Deliverables & Goals                                                                 |
| :------------- | :-------------------------------------------------------------- | :------- | :-------- | :--------------------------------------------------------------------------------------- |
| **M-EDG-13**   | Cloudflare Durable Objects Multi-User Collaborative NLE         | Edge     | `PLANNED` | Cloudflare DO + Yjs CRDT room coordination, live presence, revision log synchronization  |
| **M-EDG-14**   | Cloudflare Stream & R2 Multi-Bitrate HLS ABR Transcode Pipeline | Edge     | `PLANNED` | Automated master upload to R2, Cloudflare Stream webhook dispatch, HLS manifest delivery |
| **M-AGT-15**   | On-Device Kokoro MLX AI DJ/VJ Audio Synthesis                   | Agent OS | `PLANNED` | On-device zero-cloud neural TTS on Apple Silicon for AI VJ segment intros & commentary   |

---

### Horizon 4 · Frontier (Autonomous Broadcast Network)

| Milestone Code | Milestone Title                                         | Domain    | Status     | Key Deliverables & Goals                                                                      |
| :------------- | :------------------------------------------------------ | :-------- | :--------- | :-------------------------------------------------------------------------------------------- |
| **M-AUT-16**   | 24/7 Autonomous Linear Broadcast Programming Engine     | Edge      | `RESEARCH` | Cloudflare Workers Cron + D1 linear program scheduler generating 24-hour continuous grids     |
| **M-ROY-17**   | Autonomous OCME RIC Registry Royalty Settlement Handoff | Royalties | `RESEARCH` | Direct integration with OCME RIC Gateway SDK for automated on-chain/DID disbursement receipts |

---

## 3. Verification & Governance Ladder

All engineering additions must satisfy:

1. **Svelte Check & TypeScript Parity:** `pnpm run check` ➔ 0 errors, 0 warnings.
2. **License Compliance:** `node scripts/license-gate.mjs` ➔ 0 uncovered files.
3. **Desktop Native Tests:** `pnpm run test:desktop` ➔ 100% pass on macOS.
4. **MCP Protocol Suite:** `pnpm test:mcp` & `pnpm test:mcp:flow` ➔ All tools pass input validation and return deterministic audit receipts.
5. **No Silent Deletion & No Hidden Fallbacks:** Refusal-is-the-signal; loud classified error handling.
