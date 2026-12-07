# Architecture and contracts

UnifiedMeta runs as one strict TypeScript Worker plus Static Assets on Cloudflare Free (`cloudflare.config.ts` and `vite.config.ts` with `@tailwindcss/vite` and `@cloudflare/vite-plugin`). Existing hosted AIOMetadata (primary and backup) and AniSync remain responsible for their upstream metadata, catalogs and artwork. Existing clients and addons retain playback and tracker responsibilities.

| Route | Behavior |
|---|---|
| `GET /` | Static Tailwind v4 setup page where public users verify three pre-configured manifests, optionally customize catalogs/search, and mint one encrypted install URL. |
| `GET /api/health` | Same-origin readiness endpoint reporting whether `PUBLIC_SETUP_KEY` is configured (`private, no-store`, zero secrets). |
| `POST /api/inspect` | Same-origin, rate-limited inspection of three pre-configured manifest URLs returning sanitized provider metadata and discovered catalogs. |
| `POST /api/setup` | Same-origin, rate-limited verification and sealing of three manifests plus compact catalog/search preferences into an HKDF-SHA-256 + AES-256-GCM `u2.` install path. |
| `GET/HEAD/OPTIONS /<install-key>/manifest.json` | Authenticates `u2.` / `u1.` tokens or SHA-256 timing-safe `INSTALL_TOKEN`, aggregates enabled catalogs with user order/labels and supported meta descriptors, and exposes Backup movie catalogs/meta if Primary is down. |
| `GET/HEAD/OPTIONS /<install-key>/catalog/:type/:id(/:extra)?.json` | Forwards discovery and allowed extras (`search`, `skip`, `genre`, `similar`, `calendarVideosIds`), deduplicates `(id, type)` pairs, optionally ranks exact page-1 search titles, and fails over `movie` catalogs to Backup when matching. |
| `GET/HEAD/OPTIONS /<install-key>/meta/:type/:id.json` | Routes native Kitsu IDs to AniSync and IMDb/TMDB/TVDB/TVmaze IDs to Primary AIOMetadata, validates cross-ID matches (`tmdb:`/`tvdb:` to `tt`), projects safe metadata/artwork, and recovers exact IMDb/TMDB movies from Backup while locking series to Primary. |

## Decisions

- **Open public BYO & SSRF guards.** `PUBLIC_AIO_ORIGINS` and `PUBLIC_ANI_ORIGINS` default to empty (`""` or `"*"` in open public mode), allowing any public HTTPS host matching exact AIOMetadata (`/stremio/<profile>/[compressed/]manifest.json`) or AniSync (`/<profile>/manifest.json`) paths while blocking IPv4/IPv6 literals, localhost, private/reserved TLDs, non-443 ports, query strings, self-origin loops, and HTTP redirects (`redirect: "manual"`). Setting explicit comma-separated origins locks down a deployment to those hosts.
- **Provider ownership & failover.** Primary AIOMetadata owns `movie` and `series` catalogs and metadata (`tt`, `tmdb:`, `tvdb:`, `tvmaze:`). AniSync owns `anime` catalogs, opt-in watchlists, and native `kitsu:` metadata/episodes/filler tags. Backup AIOMetadata must differ from Primary and recovers exact IMDb/TMDB movies and matching `movie` catalogs on Primary failure, never silently mixing differing `series` episode rosters.
- **Encryption & privacy.** `src/install.ts` seals links and optional compact `deflate-raw` preferences using HKDF-SHA-256 derived keys and AES-256-GCM (`u2.`), maintaining `u1.` backward compatibility. `observability: { enabled: false }` and `X_LOCAL_OBSERVABILITY = "false"` prevent path bearer tokens from entering telemetry. Profile-bearing artwork URLs are stripped or replaced only with a verified safe `url=`/`fallback=` parameter from the same item.
- **Free-tier budget.** Capability projections cache for 60 seconds per `(tenant, flags, slot)` in isolate memory. All API and addon payloads use `private, no-store`.

`src/index.ts` owns routing, SSRF/capability discovery, failover, and upstream I/O. `src/install.ts` owns HKDF+AES-GCM encryption and preference compression. `src/protocol.ts` owns schema validation, cross-ID matching, privacy redaction, and safe artwork/metadata projection. `index.html`, `src/setup-page.ts`, and `src/setup-page.css` implement the Tailwind v4 setup interface.
