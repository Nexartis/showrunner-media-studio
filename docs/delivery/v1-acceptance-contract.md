# Version 1 delivery and acceptance contract

This contract is the implementation plan approved on 2026-08-31. It is kept
with the product so the pull request, tests, and final audit can prove the
original scope rather than redefine completion around what was built.

## Build slices

1. Establish the current SvelteKit/Cloudflare baseline, product shell, generated
   binding types, local sidecar lifecycle, CI, and repository conformance.
2. Implement the provider-neutral domain, legal state machine, migrations,
   outbox, Queue ingress, and durable Workflow.
3. Implement the Seedance 2.5 adapter, capability validation, classified
   failures, polling, cancellation, ambiguous-submission handling, streaming
   ingest, and provider fixtures.
4. Implement local artifacts, deterministic finishing, QC, truthful
   provider-origin and unsigned derivative evidence, retention, export/import,
   and crash recovery. Preserve a signed C2PA claim only when an upstream
   provider actually supplies one; v1 does not synthesize such a claim.
5. Integrate Sentinel, Kraken, receipts/authority/trust, owner preferences,
   the local option-choice decision contract, RIC registration, and the
   published HLS downstream canary seam.
6. Complete the producer UI, candidate/version review, accessibility,
   responsive behavior, observability, diagnostics, and operator links.
7. Run adversarial security, performance, failure, installation, browser,
   provider, and platform-chain audits; fix all validated findings.

## Merge-ready gates

- Framework types, format, lint, Svelte check, unit, Worker-runtime,
  integration, Playwright desktop/mobile, accessibility, build, dry-run deploy,
  startup, dependency/security, secret scan, docs hygiene, fleet conformance,
  and CubiCube gates are green.
- Sentinel login, refresh, logout, stale authority, role denial, redirect,
  origin/CSRF, and offline mutation refusal tests pass.
- Queue duplicate delivery and every Workflow retry boundary preserve exactly
  one paid provider effect or stop at `submission_unknown`.
- Provider validation covers supported, malformed, N-1/N, moderation, rate
  limit, timeout, cancellation, expiry, corrupt output, truncated download,
  wrong MIME, redirect, SSRF, and unavailable-region cases.
- Restart at every asynchronous boundary loses neither terminal output nor
  acknowledged project work.
- Two Kraken clients converge offline/online; revocation prevents future
  synchronization; collaboration never mutates provider/job truth.
- One live rights-safe Seedance bumper is ingested before provider expiry,
  finished, QC-passed, approved, receipted, and registered through RIC.
- The approved bumper becomes visible in Showrunner, enters the existing
  downstream HLS/BroadcastCubi development canary, plays, and produces
  play-record evidence.
- Local clean install, start/stop/restart, diagnostics, upgrade, rollback,
  uninstall, and work-in-progress preservation pass.
- Development domain parity passes on `studio-dev.musicvideoshow.ai` and
  `studio-assets-dev.musicvideoshow.ai`.
- The branch is current with `origin/dev`, contains no secrets or unresolved
  review findings, has green required checks, and is the repository's only
  human pull request to `dev`.

Live provider acceptance additionally requires an eligible non-US BytePlus
account, Johor-region Seedance entitlement, approved credential admission, and
an explicit spend ceiling.
