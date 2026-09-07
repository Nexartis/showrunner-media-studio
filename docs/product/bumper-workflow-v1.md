# Bumper workflow v1

## Product job

Turn an approved channel brief and rights-cleared references into an approved,
broadcast-ready 8–30 second bumper or a 30-second micro-drama clip, then
register it through the existing Showrunner asset pipeline with complete cost,
provenance, QC, and approval evidence.

The primary user is The AI Music Video Channel producer/showrunner. Creative
reviewers and rights/brand approvers are secondary users.

## Complete workflow

1. Select the versioned channel profile and bumper purpose.
2. Compose a prompt, negative constraints, timing beats, and image/video/audio
   references.
3. Record ownership, license, territory, expiry, trademark, likeness, voice,
   and provider-disclosure permissions for every reference.
4. Preflight the provider/model/region, supported capabilities, estimated
   cost, project budget, and remaining daily budget.
5. Require explicit spend approval and submit one asynchronous job.
6. Show provider and Studio lifecycle states honestly; never silently retry,
   downgrade, reroute, or replace the model.
7. Preserve immutable candidate versions and support comparison, scrubbing,
   audio audition, notes, rejection, selection, editing, and extension.
8. Preserve raw provider output and create a clearly labeled deterministic
   delivery master.
9. Run automated media, brand, safe-area, audio, integrity, and provenance QC,
   followed by human brand/rights/channel-suitability review.
10. Require a Sentinel-authenticated approver to sign the exact output hash.
11. Register the approved master through RIC as a `team_asset` with genre
    `bumper`, retain its content/media DIDs, and expose the Showrunner handoff.

Any byte-changing edit invalidates approval and creates a successor version.
Registered does not mean scheduled or aired.

## Version 1 scope

- One channel profile and one provider adapter.
- Seedance 2.5 text plus rights-cleared PNG/JPEG references assigned as
  characters, logos, locations, styles, props, or general guidance.
- Default 8–12 second bumper profile, with 8–30 second supported duration.
- Fixed 30-second micro-drama clips with a four-beat narrative scaffold.
- Asynchronous generation, polling, cancellation, timeout, and crash recovery.
- Immutable candidates, local finishing, automated QC, provenance, and cost
  receipts.
- Sentinel-authenticated approval.
- RIC registration and Showrunner visibility.
- Optional Kraken collaboration over the exact creative request that never
  grants generation, spending, approval, or publication authority.
- Local project export/import and restart recovery.

## Non-goals

- General nonlinear editing, compositing, color grading, or DAW features.
- Multiple generation providers or automatic fallback.
- Real-person likeness workflows in version 1.
- Provider callback-driven completion.
- Automatic rights approval, spending, publication, playlist insertion,
  scheduling, live-bumper replacement, or airing.
- Direct Registry, Showrunner, HLS, or BroadcastCubi storage writes.
- Public multi-tenant SaaS, marketplace, commerce, or settlement.
- Production deployment.

## Pilot outcomes

- Ten real bumper briefs completed.
- At least 70% reach approval within two paid generations.
- Median brief-to-approved-master time below 20 minutes, excluding a declared
  provider outage.
- Median provider spend below USD 12 and p90 below USD 20 per approved bumper.
- Every paid call has a prior quote and an actual receipt.
- Every reference has complete rights and consent status.
- Every approved master passes the versioned channel QC profile.
- No acknowledged local mutation is lost under crash/restart testing.
- Approved-master registration reaches Showrunner within two minutes p95.
- No hidden provider reroute, retry, or automatic publication.
