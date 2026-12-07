# Architecture and contracts

UnifiedMeta uses one strict TypeScript Worker on Cloudflare Free, with native fetch and the pinned `cf` toolchain. The two configured hosted upstreams remain responsible for their metadata, catalogs and artwork. Existing clients and addons retain playback and tracker responsibilities.

| Route | Phase 1 behavior |
|---|---|
| `/<install-key>/manifest.json` | Assemble a stable gateway identity, reviewed namespaced catalogs and supported meta descriptors from both configured manifests. |
| `/<install-key>/catalog/:type/:id.json` | Forward discovery with the exact original upstream catalog ID. |
| `/<install-key>/catalog/:type/:id/:extra.json` | Forward allowed search, genre and skip extras with their original path encoding and pagination. |
| `/<install-key>/meta/:type/:id.json` | Route a supported native ID to one upstream, then validate and project the response. |

The route and encoding evidence is in the [Phase 0 research](RESEARCH.md#catalogs-extras-and-pagination). The gateway authenticates before upstream access with a revocable path credential. Provider URLs come from secret bindings and must match an exact HTTPS origin and a supported manifest path. Redirects are rejected. Fetches have deadlines and decoded-body caps.

## Decisions

- **Provider ownership.** AIOMetadata owns the supported IMDb and regular title routes. AniSync owns native Kitsu routes. The selected provider must advertise the route. Catalog IDs use `<provider>.<type>.<original-id>` so the same upstream catalog ID in movie and series stays distinct. AniSync anime rows retain each card's own movie or series type.
- **Identity and failures.** Validate envelopes, title identity and type, and preserve native video IDs, order, episode numbering and safe artwork. An unavailable primary remains unavailable until an equivalent fallback has been verified. A fresh manifest can omit an unavailable provider when another provider is still usable.
- **Private state.** A 60-second isolate-local capability cache limits repeated manifest reads. Configured catalog and metadata payloads are private/no-store. Diagnostics contain provider, resource and reason. This keeps credentials, embedded playback data and identifiable artwork links out of gateway output and logs.
- **Free-tier budget.** Phase 1 uses one resource fetch, with as many as two manifest reads for cold aggregation. Assets, databases, scheduled jobs, additional Workers and runtime mapping datasets are deferred until a demonstrated requirement warrants them. Production readiness requires separately authorized on-Worker CPU and latency measurements.

`src/index.ts` owns routing, capability discovery and upstream I/O. `src/protocol.ts` owns validation and response projection. `tests/gateway.test.mjs` contains deterministic integration fixtures and `tests/live-check.mjs` compares configured responses against the local Worker. See the [compatibility report](COMPATIBILITY-REPORT.md) for passed and pending checks.
