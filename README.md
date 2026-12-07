# UnifiedMeta

Cloudflare Free-only metadata aggregation, validation and correction gateway for Stremio and Nuvio.

**Status:** Phase 0 research documented. Phase 1 awaits approval after review.

## What it does
One installed manifest, existing upstream catalogs, AIOMetadata for movies/regular TV, AniSync for anime, verified mappings and safe fallbacks. Correct only what is missing or demonstrably wrong. Retain original metadata and artwork where valid.

## What it does not do
No watch progress/history, tracker login/sync, media playback, stream aggregation, independent poster generation or new comprehensive metadata database. Stremio and Nuvio manage progress; existing integrations manage tracking. Existing AniSync overlays are forwarded as supplied, not generated or updated by us.

## Hosting
All infrastructure we own runs on Cloudflare Free. Existing hosted AIOMetadata and AniSync remain external dependencies. Free quota exhaustion or upstream outages may reduce availability; there is no paid fallback.

## Start
Read [AGENTS.md](AGENTS.md), then review the local [Phase 0 research](docs/RESEARCH.md) before requesting Phase 1.

## Documents
- [Project specification](docs/PROJECT-SPEC.md)
- [Architecture and contracts](docs/ARCHITECTURE.md)
- [Mapping rules](docs/MAPPING-RULES.md)
- [Security and caching](docs/SECURITY-AND-CACHE.md)
- [Implementation plan](docs/IMPLEMENTATION-PLAN.md)
- [Phase 0 research](docs/RESEARCH.md)
- [Source register](docs/SOURCES.md)
- [Acceptance tests](docs/ACCEPTANCE-TESTS.md)
- [Free-tier deployment constraints](docs/CLOUDFLARE-FREE.md)

`config/` documents future configuration inputs; `tests/fixtures/` describes sanitized test fixtures. No real credentials are included.
