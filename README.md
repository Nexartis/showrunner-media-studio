# The AI Music Video Show Media Studio

The Media Studio is the local-first CubiCube production sidecar for The AI
Music Video Show. Its first complete workflow turns a rights-cleared creative
brief into an approved, broadcast-ready channel bumper with durable cost,
provenance, quality-control, and approval evidence.

Status: active development for a merge-ready pull request to `dev`.

## Product boundary

The Studio owns creative projects, provider-generation requests, candidate
versions, local media custody, finishing, review, and execution receipts. It
does not own identity, Registry content truth, Showrunner programming,
BroadcastCubi schedules, Kraken membership, or playback evidence.

The approved handoff is:

`Media Studio → RIC/Registry → Showrunner Assets → HLS → BroadcastCubi`

## Runtime

- Local sidecar: `http://127.0.0.1:5176`
- Development UI/API: `https://studio-dev.musicvideoshow.ai`
- Development asset broker: `https://studio-assets-dev.musicvideoshow.ai`
- Production hostname reserved, not deployed: `studio.musicvideoshow.ai`

See:

- [Architecture](docs/architecture/media-studio-v1.md)
- [Bumper product contract](docs/product/bumper-workflow-v1.md)
- [Version 1 acceptance contract](docs/delivery/v1-acceptance-contract.md)
- [Architecture decision](docs/decisions/ADR-001-media-studio-boundaries.md)
