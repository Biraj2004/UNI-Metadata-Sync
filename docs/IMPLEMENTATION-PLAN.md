# Implementation plan

## Phase 0 — evidence and feasibility (complete)

The [research report](RESEARCH.md) records pinned upstream revisions, licenses, public endpoint tests, scope collisions, client behavior, and Cloudflare Workers Free limits.

## Phase 1 — minimal unified gateway (complete)

Implemented one strict TypeScript Cloudflare Worker (`src/index.ts`, `src/protocol.ts`) with native fetch, pinned `cf`, ignored local `.dev.vars`, `private, no-store` responses, protocol CORS, SHA-256 timing-safe single-tenant auth, exact SSRF/origin/path checks, redirect rejection, streamed byte limits, and isolate-local 60s capability caching.

## Phase 2 — validation and verified mapping corrections (complete)

- Fixed `tmdb:`/`tvdb:` cross-ID meta validation (`matchesRequestedId` verifying `imdb_id`, `_imdbId`, `tmdbId`, `_tmdbId`, `tvdbId`, `_tvdbId`, `ids.*`) so requests like `tmdb:27205` resolving to `tt1375666` succeed instead of returning 502.
- Expanded safe metadata projection (`landscapePoster`, `writers`, `certificationLocal`, `trailers`, safe `links`, `app_extras.cast` portraits/roles) while stripping embedded `streams` and internal `_rawPosterUrl` fields.
- Implemented Backup AIOMetadata failover for exact IMDb/TMDB `movie` metadata, matching `movie` catalogs, and degraded `/manifest.json` movie availability while strictly preventing silent `series` episode mixing.
- Preserved native Kitsu episode continuity, split cours/arcs, movie vs. TV recuts, and `[Filler]`/`[Mixed]` labels.

## Phase 3 — search, catalog and artwork refinement (complete)

- Replaced the narrow catalog allowlist with dynamic user-configured catalog discovery (`movie`/`series` from AIOMetadata excluding internal pseudo-lists/errors; `anime` catalogs and explicit opt-in watchlists from AniSync; optional opt-in for AIOMetadata anime rows).
- Added support for AIOMetadata compressed config URLs (`/stremio/:uuid/:compressed/manifest.json`) and safe extras (`similar`, `calendarVideosIds`).
- Implemented `(id, type)` deduplication, configurable page-1 exact-title-first search ranking (preserving `skip` pagination boundaries), and safe `url=`/`fallback=` extraction when an upstream decorated poster embeds a profile token.
- Implemented customizable catalog visibility, ordering, and display labels sealed inside `u2.` tokens.

## Phase 4 — client compatibility and performance (complete locally; physical devices pending)

- Added `OPTIONS` preflight CORS and `HEAD` support for Stremio/Nuvio transports.
- Verified local `cf dev` Worker parity across 19 live metadata routes (including 1,410-episode One Piece, 366-episode Bleach, TYBW cours, Mugen Train movie/TV, Breaking Bad, Money Heist, Doctor Who, Naruto, HxH, FMA) and 6 live catalog routes, plus Chromium viewport verification (`375x812`, `768x1024`, `1440x900`).
- Bundled Worker size measured 59.10 kB uncompressed (`16.03 kB` gzip) with `15` static assets (`6.28 kB` setup JS); 1,410-episode fixture projection measured ~19–33 ms in Node test runner. Production deployed CPU p50/p95 and physical Stremio/Nuvio Mobile/TV runs remain documented for post-deploy traffic verification.
- Implemented tenant-isolated isolate LRU+SWR response caching (`96` entries / `6 MB` max, `ctx.waitUntil` background revalidation), request coalescing, UTC midnight + scheduled episode-release invalidation, duplicate AIOMetadata suppression, strict AIOMetadata-before-AniSync catalog ordering, segregated **Anime Movies** and **Anime Series** search catalogs, exact-title search ranking, `12s` metadata timeout for slow cold anime lists, `AIOMETADATA_BACKUP_ORIGIN` single-tenant support, and `pruneUnreleasedPlaceholders` trimming synthetic tail stubs (`One Piece` `1410 -> 1181`, `Detective Conan` `1585 -> 1224..1226`).

## Phase 5 — public configuration UI and Cloudflare deploy readiness (`v0.2.0`)

- Built a streamlined Tailwind CSS v4 (`@tailwindcss/vite`) public setup application (`index.html`, `src/setup-page.css`, `src/setup-page.ts`) with strict CSP (`public/_headers`), prominent pre-configuration disclaimer, explanation of resolved flaws, optional AniSync watchlist forwarding opt-in (without manual per-catalog customization), HKDF-SHA-256 + AES-256-GCM (`u2.`) stateless token encryption with canonical RFC 4648 base64url checks (`src/install.ts`), `/api/health` (`v0.2.0`), `/api/inspect`, and `/api/setup`.
- Added geometric brand masters and variants (`assets/brand/`), served PWA/favicon/OpenGraph/addon visuals (`public/`), Stremio manifest `logo`/`background` artwork, `#credits` & `CREDITS.md`, maintainer attribution (`Biraj Sarkar` / `Biraj2004`), live setup `#health-pill` + per-field live URL/duplicate badges + automatic gateway charm summary + `target="_blank" rel="noopener noreferrer"` across all 23 external links, and GNU AGPL-3.0 governance/policy texts (`LICENSE`, `PRIVACY.md`, `TERMS.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`).
- Hardened Primary -> Backup failover with per-scope isolate `429`/outage cooldowns (`Retry-After` `15–120s`, `45s` default on `429`; `20s` on `5xx`/timeout), matching `movie` & `series` discovery/search catalog failover, manifest outage recovery, short `30s`/`90s` emergency failover cache TTLs, and accurate `rate_limited` / `Retry-After` diagnostics while keeping `series` episode metadata strictly locked to Primary.
- Hardened security & parity verification: added `X-Frame-Options: DENY` and `Cross-Origin-Opener-Policy: same-origin`, aggregate `compareAioCapabilities` (`summary.aioParity` checking Primary vs. Backup catalog and movie ID prefix alignment without leaking custom names or URLs), upfront identical-AIOMetadata guidance, default-on `Forward AniSync watchlists` UX matching AniSync's checked catalogs, and `44px` inline hero guide touch targets.
- Verified `npm run typecheck`, `npm run lint`, `npm test` (`34/34`), `npm run build` (`62.90 kB` Worker / `18` static assets / `8.66 kB` client JS), `npm run test:live` (`22/22` metadata + `12/12` catalogs + `aioParity.exactMatch: true`), headless Chromium verification across `320x568`–`1440x900`, and `npx cf deploy --prebuilt --dry-run`. Live production instance is deployed at `https://uni-metadata-sync.newkid.workers.dev/` (`GET /api/health` returning `setupReady: true`) and documented in [`README.md`](../README.md).

## Phase 6 — stability, mobile resilience & cross-route parity (`v0.5.0–v0.5.5`, complete)

<p align="center">
  <img src="../assets/diagrams/anime-cross-route-parity.svg" alt="UnifiedMeta Cross-Route Identity Lock &amp; Episode Parity" width="900" />
</p>

- **Cross-route anime annotation parity & stub protection:** Reconciles `[Filler]`, `[Mixed]`, and `[Recap]` badges bidirectionally across verified `tt*` and `kitsu:*` anime pairs (`syncAnimeAnnotations`, `9/9` live pairs), adds `/3/find/{imdb_id}` fallback and `prewarm` enrichment fixes (`src/enrichment.ts`), rescues incomplete Primary HTTP 200 movies from Backup/TMDB, and stops undated sparse search stubs (`Waktu Maghrib`) from outranking full dated releases.
- **L2 PoP Edge Cache (`caches.default`) & LKG survival:** Persists validated non-watchlist catalogs, meta, and capabilities in Cloudflare's PoP `caches.default` under SHA-256 tenant keys (`single-pass bodyJson` serialization), serves expired Last-Known-Good (`LKG`) entries (`HTTP 200`) on upstream outages, decouples `getCapabilities`/SWR caller signals, and performs non-aborting Backup hedging (`8s` discovery / `4.5s` search / `5s` title detail + `15–18s` `waitUntil` completion).
- **Catalog completeness & UI polish:** Raised `responseLimits.catalog` to `2 MB` (`Trending Global`, `Netflix Series`), added `tvdbc:` collection and `calendar-videos` `metasDetailed` support, preserved AniSync discovery/search rows past 150+ AIOMetadata catalogs, and synchronized Setup UI status badges cleanly when server validation rejects HTTPS SSRF inputs (`src/setup-page.ts`).
- **Verification on `main` (`d636ccb`):** Passed `npm run typecheck`, `npm run lint` (`0` warnings/errors), `npm test` (`67/67`), `npm run test:live` (`37/37` meta, `9/9` anime cross-route parity, `12/12` catalogs, `/api/setup` `201`), `48/48` manifest non-search catalog completeness (`HTTP 200`, `40 ms` warm `p50`), Chrome CDP (`Mobile 5G`, `Slow 4G`, `Slow 3G`, `Offline -> Online`) in `NuvioWebEnhanced`, `npm run build` (`123.45 kB` / `30.74 kB` gzip), and `npx cf deploy --prebuilt --dry-run`.

- **Latest release (`v0.6.0` on `main`) — cellular stability, artwork sizing & OVA-hijack parity:**
  - Raised `responseLimits.meta` to `4 MB` while decoupling L1 RAM (`2.2 MB` per-entry cap) from Cloudflare PoP L2 `caches.default` (persisting up to `4 MB` anime series and `ann:v1:*` filler annotations), normalized non-SVG `image.tmdb.org` `/original` & `/w780` card artwork to `w500` (`w1280` backdrops), prevented transient enrichment timeouts/503s from poisoning `negativeTTL`, exempted completed static items from UTC midnight resets (`dayBound: false`), and capped LKG emergency survival at `24h`.
  - Added fail-closed OVA-hijack and sequel-season recovery (`src/anime-recovery.ts`) using `https://kitsu.app/api/edge/*` (`redirect: "manual"`), Kitsu `media-relationships` (`sequel`) graph verification + `thetvdb/series` fallback + duplicate `video.id` deduplication, plus `hasAnyTags` partial-annotation fix, `/v3/${version}/` L2 cache epoch, and hardened `tests/live-check.mjs` episode-correspondence validation (healing *Black Clover* `tt7441658 / tvdb:331753 / tmdb:73223` S1 `170` + S2 `12` eps and bringing *One Piece* `1181/1181`, *Detective Conan* `1224/1224`, and *FMA: Brotherhood* `64/64` to exact cross-route parity).
  - Verified on `main` (`npm run typecheck` `0` errors, `npm run lint` `0` warnings/errors, **`82/82`** unit tests, **`npm run test:live`** `0` failures in local `workerd` across `32` meta routes + `12/12` correspondence pairs + `12/12` catalogs, `npm run build` `156.72 kB` / `38.45 kB` gzip Worker, `npx cf deploy --dry-run` `153.05 KiB` / `37.38 KiB` gzip upload).

## Cellular stability release gates

The candidate adds operator-only timing, cache-first quality checks, bounded recovery, provider authority during hedges, and targeted metadata and privacy validation. It adds no paid service or binding for persistent storage. Test regional revision equality, admission and fail-open behavior before enabling Durable Objects. Changes to freshness intervals, validators for conditional responses, and artwork fallback need comparative evidence before rollout. Production promotion requires configured isolated endpoints, candidate Android and mobile-web acceptance, and Free Worker CPU evidence. See [current evidence](COMPATIBILITY-REPORT.md#cellular-stability-candidate--12-december-2026).

## Out of scope across all phases

Watch progress/history/continue watching, tracker OAuth/sync/write-back, playback, stream aggregation, custom poster rendering, paid infrastructure, and standalone metadata databases.
