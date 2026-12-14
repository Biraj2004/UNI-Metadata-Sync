# Implementation plan

[Current handoff](HANDOFF.md) · [Architecture](ARCHITECTURE.md) · [Compatibility evidence](COMPATIBILITY-REPORT.md) · [Local testing](LOCAL-TESTING.md)

## Delivered milestones

| Phase | Delivery |
| --- | --- |
| 0 · Research | Pinned upstream revisions, mapped protocol and client behavior, and evaluated Cloudflare Workers Free. [Research](RESEARCH.md) |
| 1 · Gateway | Delivered the manifest, catalog and metadata routes, input and response validation, and single-tenant local testing. |
| 2 · Metadata integrity | Added cross-ID validation, safe artwork and field projection, and verified movie fallback. Preserved native episode IDs and release scope. |
| 3 · Catalogs and search | Discovered catalogs from configured providers, forwarded supported extras, split anime search by media type, and preserved pagination. |
| 4 · Client and performance checks | Added HEAD and CORS handling, coalesced requests, and introduced client compatibility checks. The completed and pending client checks are recorded separately. |
| 5 · Public setup | Shipped the bring-your-own-manifest website, capability comparison, watchlist preference, and encrypted install URLs. |
| 6 · Stability | Added data-center-local caching, bounded Primary/Backup recovery, scoped anime annotation parity, and validated recovery from upstream OVA and episode-list defects. |

## Current maintenance

Version **0.6.0** is deployed and verified across `typecheck`, `lint`, `92/92` tests, `cf build`, live health, and custom-poster isolation. The completed runtime work retains compatible edge snapshots (`b66afea`), keeps numbered videos visible after filename cleanup (`f557a32`), skips redundant Kitsu mapping discovery (`9300eff`), and delivers opt-in signed `/poster` templates with per-install credential isolation, placeholder rejection, rate limiting (`PUBLIC_POSTER_LIMIT`), and `302` backup fallback (`f66c87e`, `d96bc84`). Final cross-client checks verified identical episodes/streams between `tt*` and `kitsu:*` routes while confirming client Library/Watched matching boundaries remain owned by `NuvioMobile` and `NuvioWebEnhanced`. Historical bundle sizes, timeouts, and test counts belong to the release that recorded them. [Current verification](HANDOFF.md) · [Runtime contracts](ARCHITECTURE.md)

The phone benchmark points to long response bodies and concurrent artwork transfers on slow links. Collect a paired measurement before changing metadata deadlines, image handling, or cache freshness. Measure the affected payload or image host and preserve the first response's existing metadata and artwork quality. [Benchmark and limits](COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026)

## Release checks

1. Run typecheck, lint, automated tests, build, and Cloudflare packaging dry run. Run the configured-provider suite with an isolated cache when checking first responses.
2. Compare catalog types, extras, order, pagination, title IDs, episode IDs, artwork, and release freshness. Cover the relevant movie, regular TV, anime, split cour, and special cases. Use verified scope when a correction needs metadata from a second provider.
3. Keep existing installations available. Record gateway, artwork host, and application observations separately. Verify the exact candidate and production revisions in before-and-after runs. Use physical Android and Nuvio Web where available. Track stock Stremio, TV clients, physical 4G, other SIMs, and packet loss independently.
4. Verify Worker CPU, tail latency, and plan limits for material runtime changes. Keep one Worker on Cloudflare Free. Any additional infrastructure requires a measured need and explicit approval.
5. Update the [handoff](HANDOFF.md) and [compatibility report](COMPATIBILITY-REPORT.md) with the observed result.

Playback, streams, tracking, watch progress, poster generation, and bulk metadata storage are outside the project scope.
