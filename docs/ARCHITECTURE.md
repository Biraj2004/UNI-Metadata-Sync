# Architecture and contracts

[Setup and deployment](../README.md) · [Local testing](LOCAL-TESTING.md) · [Compatibility evidence](COMPATIBILITY-REPORT.md) · [Maintainer handoff](HANDOFF.md)

UnifiedMeta runs on one Cloudflare Worker with Static Assets. Primary AIOMetadata, Backup AIOMetadata, and AniSync continue to supply the configured catalogs and metadata. UnifiedMeta validates and routes their responses. Provider artwork loads from its image hosts. Opted-in custom posters use the signed gateway route below. Playback and tracking stay with clients and their other addons.

![Primary, Backup, AniSync, and optional enrichment through one Worker](../assets/diagrams/architecture-overview.svg)

## HTTP routes

| Route | Contract |
| --- | --- |
| `GET /` | Setup page for three already configured provider links. The optional AniSync watchlist preference is enabled by default in the UI. |
| `GET /api/health` | Returns `ok`, `setupReady`, and `version`. Readiness indicates a configured setup key. |
| `POST /api/inspect` | Same-origin, rate-limited inspection of provider capabilities. Reports a sanitized Primary/Backup comparison. |
| `POST /api/setup` | Validates the three manifests and returns an encrypted `u2.` installation path. The Primary and Backup links must differ. Capability comparison covers published declarations, not each downstream response. |
| `GET /<install-key>/manifest.json` | Advertises `catalog` and `meta`. The Worker accepts `u2.`, legacy `u1.`, and the private development token when configured. |
| `GET /<install-key>/catalog/:type/:id(/:extra)?.json` | Returns `{ "metas": [...] }` or the catalog's supported detailed envelope. Forwards supported `search`, `skip`, `genre`, `similar`, and `calendarVideosIds` extras. |
| `GET /<install-key>/meta/:type/:id.json` | Returns `{ "meta": {...} }` for a validated title. Retains native title and video identities. |
| `GET /<install-key>/poster` | Optional signed raster artwork route. It verifies the installation and template binding before fetching. It redirects to the safe provider poster on supported failure paths. |

Addon routes support HEAD and OPTIONS. A valid empty result can return HTTP 200, while an unavailable upstream can produce HTTP 503 with retry guidance. The Worker bounds upstream response bodies to 256 KiB for manifests, 2 MiB for catalogs, and 4 MiB for metadata. [Gateway implementation](../src/index.ts)

## Decisions

### Provider ownership and identity

- Primary AIOMetadata owns movie and regular TV metadata. Backup can provide matching movie and series catalogs and eligible movie metadata. The Tomodachi Game IMDb route is a verified series exception and requires the same 12 ordered Kitsu video IDs and Season 1 numbers.
- AniSync owns native `kitsu:` details and anime catalogs. The gateway translates compatible movie and series requests when an AniSync manifest advertises only an `anime` metadata route. It validates the returned type and native ID before using the response.
- Catalog IDs are namespaced and translated back for retrieval. Title IDs, display coordinates, and video IDs are preserved as separate fields. Anime Movies and Anime Series search can share a single upstream fetch. Exact-title ranking applies to the first page.
- Corrections require scope evidence. For example, the Black Clover repair verifies that a returned small OVA belongs to a different release and checks the intended TV series before using the AniSync episodes. Cross-route annotation reconciliation uses exact episode matches (`kitsu:<id>:<ep>`) and can backfill missing `video.thumbnail` stills from the already-fetched sibling provider without overwriting existing valid stills or issuing extra subrequests. Unannounced synthetic tail entries can be pruned while legitimate dates and specials are preserved.
- Optional Kitsu, TMDB, and MDBList work fills verified display fields. When the validated native Kitsu payload already has a TMDB ID, the gateway can skip speculative discovery of that ID. Normal release-scope validation still applies. [Enrichment implementation](../src/enrichment.ts) · [Anime recovery](../src/anime-recovery.ts)

![Verified anime identity and annotation reconciliation](../assets/diagrams/anime-cross-route-parity.svg)

### Caching and freshness

- L1 is isolate-local memory with up to 96 entries, about 8 MiB total, and a 2.2 MB per-metadata-entry admission cap. L2 uses the serving Cloudflare data center's Cache API. Eligible large metadata can be served from L2 even when it cannot enter L1.
- Cache keys use tenant-scoped digests. Setup, manifests, watchlists, empty data misses, and errors use `private, no-store` on client responses. Eligible nonempty data can be cached privately by the client. Shared watchlist payload caching is excluded.
- Static completed titles can reuse accepted data across UTC midnight. Live catalogs and changing titles have date and release boundaries. Compatible deployments reuse the `v4/0.6.0` cache namespace. Change the affected key format when the payload or validation becomes incompatible.
- Sparse or shorter refreshes cannot replace still-usable accepted snapshots. The emergency last-known-good ceiling is 24 hours from publication, subject to eligibility and eviction. Cache contents can differ across data centers. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

### Upstream budgets and recovery

| Request | Foreground wait | Eligible delayed Backup |
| --- | ---: | ---: |
| AIOMetadata search | 4.5 s | 2.5 s |
| AniSync search | 4.2 s | — |
| Discovery catalog | 8 s | 3.2 s for matching AIOMetadata catalogs |
| Metadata details | 5 s | 3.2 s for eligible movie attempts |

A catalog hedge allows a slow Primary request to keep running. A speculative Backup result can answer the current request while Primary continues. It only becomes the accepted cache entry when Primary fails and no usable snapshot exists. Primary cooldown handles rate limits and unavailable providers. Configured background recovery can keep qualified AIOMetadata or AniSync requests running up to their respective 20 s or 18 s upstream budgets. These settings control gateway waits. The client's connection, response body transfer, and image requests can extend visible loading time. [Phone benchmark](COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026)

### Setup and privacy

Configured links are bearer URLs. The public setup UI seals them with HKDF-SHA-256 and AES-256-GCM under the operator's secret. The Worker opens the token in memory for routing. Provider URL validation, redirect rejection, readiness and rate limits, response sanitization, and disabled Worker observability are described in the [security policy](../SECURITY.md). See the [privacy policy](../PRIVACY.md) for caching, artwork, and revocation.

### Optional custom posters

Setup seals the user's template and any URL keys in the `u2.` install token (stripping credential query parameters from emitted `/poster` URLs). The gateway emits an HMAC-signed image URL for an eligible title (`movie`/`series`, with `anime` mapped to `series` and `square` or unsupported IDs kept on upstream artwork) and leaves the title ID, episode list, thumbnails, and other artwork fields intact. The signed request binds the installation, origin, safe backup poster (`fb`), and encoded template digest (`v`). Query punctuation stays encoded through setup. The image fetch goes to the configured HTTPS origin with redirects disabled (`redirect: "manual"`, `4.5 s` timeout, `4 MiB` cap).

Successful raster images are bounded to 4 MiB. The gateway verifies image headers (excluding SVG), rejects known `"Unknown Title"` placeholder hashes, and caches accepted images under an installation-scoped SHA-256 digest in the serving Cloudflare data center (`private` client caching). A separate uncached-fetch limiter (`PUBLIC_POSTER_LIMIT`, `240/60 s`) leaves catalog and metadata budgets independent. A rejected response, known placeholder, timeout, or rate-limited request returns HTTP `302` straight to the safe original AIOMetadata or AniSync `fb` poster (`1 h` edge-cached on permanent failures/placeholders; `private, no-store` on transient `5xx`/`429`/timeout errors). Unknown valid placeholder images remain a limitation of external artwork services. [Implementation](../src/poster.ts) · [Measured conditions](COMPATIBILITY-REPORT.md#custom-poster-url-benchmark-and-fallback--14-december-2026)

## Source map

| File | Responsibility |
| --- | --- |
| [`src/index.ts`](../src/index.ts) | Requests, provider ownership, failover, capabilities, and caches |
| [`src/protocol.ts`](../src/protocol.ts) | Wire validation, identity checks, and response and artwork projection |
| [`src/enrichment.ts`](../src/enrichment.ts) | Verified optional metadata enrichment |
| [`src/anime-recovery.ts`](../src/anime-recovery.ts) | Recovery of verified anime series and season scope |
| [`src/install.ts`](../src/install.ts) | Encrypted setup tokens (`u2.`, including optional custom poster template) and legacy install support |
| [`src/poster.ts`](../src/poster.ts) | HMAC-signed poster URL projection, placeholder detection, edge caching, and provider fallback |
| [`index.html`](../index.html) and [setup client](../src/setup-page.ts) | Public setup page |
