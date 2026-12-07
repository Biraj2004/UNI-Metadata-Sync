# UnifiedMeta

Cloudflare Free-only metadata aggregation, validation and correction gateway for Stremio and Nuvio.

**Status:** Phase 1 gateway implemented for local testing. Hosted performance and installed Stremio clients still need verification.

## What it does
One installed manifest, existing upstream catalogs, AIOMetadata for movies/regular TV, AniSync for anime, verified mappings and safe fallbacks. Correct only what is missing or demonstrably wrong. Retain original metadata and artwork where valid.

## What it does not do
No watch progress/history, tracker login/sync, media playback, stream aggregation, independent poster generation or new comprehensive metadata database. Stremio and Nuvio manage progress; existing integrations manage tracking. Existing AniSync overlays are forwarded as supplied, not generated or updated by us.

## Hosting
All infrastructure we own runs on Cloudflare Free. Existing hosted AIOMetadata and AniSync remain external dependencies. Free quota exhaustion or upstream outages may reduce availability; there is no paid fallback.

## Start
Start with the [current handoff](docs/HANDOFF.md) and [AGENTS.md](AGENTS.md). The [local testing guide](docs/LOCAL-TESTING.md) covers the Worker on port 8787 and client checks. The [compatibility report](docs/COMPATIBILITY-REPORT.md) records the results.

## Documents
- [Implementation plan](docs/IMPLEMENTATION-PLAN.md)
- [Current architecture](docs/ARCHITECTURE.md)
- [Phase 0 research](docs/RESEARCH.md)
- [Local testing](docs/LOCAL-TESTING.md)
- [Compatibility report](docs/COMPATIBILITY-REPORT.md)

See [configuration inputs](config/README.md) and [fixture notes](tests/fixtures/README.md). Additional planning documents remain in the local `docs/` directory.
