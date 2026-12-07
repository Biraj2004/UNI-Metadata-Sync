# Compatibility report

Checked locally on 7 December 2026. UnifiedMeta ran with `cf` 1.0.0-rc.7 (`workerd`), Vite+ 1.4.0, `@tailwindcss/vite` 4.3.5, and Node.js 24.22.1. Reference checkouts (`NuvioWebEnhanced` and `nuvio-google-search`) were not modified.

## Gateway and configured upstreams

`npm run test:live` tested `/api/health` (`v0.2.0`), the single-tenant gateway (`52` catalogs with segregated `Anime Movies` + `Anime Series`), live Backup AIOMetadata movie endpoint (`tt1375666` `200 OK`), and the public 3-link `/api/setup` (`u2.` token, `55` active catalogs) against live configured upstreams (`AIOMetadata v4.2.3` primary and backup, `AniSync v1.5.3`).

All 22 metadata routes returned HTTP 200 with client-scoped `Cache-Control: private, max-age=..., stale-while-revalidate=...` (`90s/300s` for ongoing/recent titles, `600s/1800s` for completed titles), exact `meta.id` and `type` parity, poster/background/thumbnail parity, and filler tag preservation. Ongoing shows automatically trimmed synthetic unannounced trailing placeholder stubs while keeping aired, announced, and next TBA preview slots:

| Route | Source | Raw Videos | Kept Videos | Fillers Kept | Observation |
|---|---|---:|---:|---:|---|
| One Piece `kitsu:12` | AniSync | 1184 | 1184 | 97 | Kept all `1..1184` valid episodes (`<= rawVideos`, `0` unannounced tail stubs present today; `private, max-age=90`) |
| One Piece `tt0388629` | AIOMetadata | 1410 | 1181 | 0 | Kept `1..1180` released + `Episode 1181` TBA slot (`74 KB` saved) |
| Detective Conan `kitsu:210` | AniSync | 1228 | 1224 | 549 | Kept `1..1222` aired + `1223` Dec 12 announced + `1224` TBA slot; pruned `4` trailing stubs |
| Detective Conan `tt0131179` | AIOMetadata | 1585 | 1226 | 0 | Kept `1..1225` (including Thirty-One Island parts 1–3) + `1226` TBA slot; pruned `359` synthetic stubs (`103 KB` saved) |
| Bleach `kitsu:244` | AniSync | 366 | 366 | 162 | Finished series untouched; `162` filler labels preserved (`private, max-age=600`) |
| Naruto `kitsu:11` / Shippuden `kitsu:1555` | AniSync | 220 / 500 | 220 / 500 | 89 / 201 | Finished series untouched; all filler labels intact |

All 12 tested live catalog queries (`tmdb.trending` `634 ms -> 23 ms`, `mdblist.126135` `657 ms -> 16 ms`, `search.series` & segregated `anisync_search_movies` / `anisync_search_series` for Demon Slayer, One Piece, Detective Conan, and Bleach ranking exact movies/series `#1` with shared coalesced cold hits of `15–17 ms` on the companion split row, plus `anisync_schedule` Monday) matched expected counts and strict AIOMetadata-before-AniSync ordering with zero duplicates.

## Setup website & browser responsiveness

Tested `http://127.0.0.1:8787/` in Chromium across `320x568` (Small Mobile), `375x812` (Mobile), `768x1024` (Tablet), `1024x768` (Laptop), and `1440x900` (Desktop) viewports:

- Zero console/CSP errors and zero failed network requests across static assets (`/`, `/brand-mark.svg`, `/favicon.svg`, `/site.webmanifest`, CSS/JS modules).
- Zero horizontal overflow at `1440x900`, `768x1024`, and `375x812`; single-line mobile header links (`Why`, `How it works`, `Credits`); form positioned above routing reference on mobile/tablet while keeping desktop 2-column layout.
- Verified `#credits` section (`border-t border-rule py-10 sm:py-14`: clean `55.99 px` gap at `1440x900` and `40.00 px` gap at `375x812` between every card and adjacent section/footer divider line, including `#credits` card bottom to `<footer>` border), Creator & Maintainer card (`Biraj Sarkar` / `@Biraj2004`), and colophon footer (`Source`, `AGPL-3.0`, `Privacy`, `Terms`, `Security`, `Credits`).
- Verified `v0.2.0` streamlined setup UX, FAQ & SEO/AEO stack, AIOMetadata parity checks, `dvh` sticky-footer shell (`min-height: 100vh; min-height: 100dvh; scrollbar-gutter: stable`), security headers, and zero-CLS interactions in Chromium across `320x568`, `375x812`, `768x1024`, `1024x768`, and `1440x900`: zero catalog-customization panel/drawer (`0` matching controls), single-row responsive header nav (`Why`/`Setup`/`FAQ`/`Credits`), fixed-size `/api/health` readiness badge (`Ready · v0.2.0`), `#opt-watchlists` checked by default, identical Primary-vs-Backup AIOMetadata guidance + post-setup `aioParity` & `Outage & 429 failover ready` summary, `0.000px` CLS shift across labels/inputs/buttons/badges on `320px`, `375px`, and `1440px` even with ultra-long URLs, `0.000px` horizontal shift across FAQ toggles (`1024px` & `1440px`), interactive 10-question `#faq` accordion, valid JSON-LD `@graph`, `/robots.txt` + `/sitemap.xml` + `/llms.txt` `200 OK`, all `23/23` external links verified with `target="_blank" rel="noopener noreferrer"`, `>= 44px` touch targets, zero CSP/console/404 errors, and `0` horizontal overflow at every viewport (`scrollDeltaX = 0`). Live `.dev.vars` `/api/setup` returned `201` with `aioParity.exactMatch: true` (`48/48` catalogs & movie ID prefixes matched).
- Verified pre-configuration disclaimer visibility, duplicate Primary/Backup detection (`aria-invalid="true"`), and SSRF loopback rejection (`HTTP 400` inline error on `primary`).

## Nuvio Web Enhanced & open client checks

- Live `web.stremio.com` (`Guest` mode) installed `UnifiedMeta v0.2.0` and searched `One Piece` (`TMDB - Search - Movie`, `TVDB - Search - Series`, `Anime Movies`, `Anime Series`):
  - Caught a real client compatibility bug where publishing two separate `"name": "meta"` entries in `manifest.resources` caused Stremio Web to drop the second (`kitsu:` / `anime`) entry (`"No addons were requested for this meta!"`). Merged all active `meta` types and `idPrefixes` into one unified `"meta"` resource entry in `src/index.ts` (`mergeMetaResources`) with unit test verification.
  - On `One Piece` (`#/detail/series/tt0388629`), built-in Cinemeta (higher install priority) returned 24 seasons (`Season 1`–`23` + `Special`, `1,179` regular + `63` specials, `0` gaps, `S20E14` grouped under Season 20 instead of 21), whereas direct UnifiedMeta routes served AIOMetadata `tt0388629` (`1,181` episodes, `0` `[Filler]` tags) and AniSync `kitsu:12` (`1,181` continuous episodes, `97` `[Filler]` tags preserved, `1181` next TBA slot).
- Current `NuvioWebEnhanced` (`localhost:3000`, Next.js 16.4.6) guest mode redirected `/settings?section=addons` to `/login` (`AUTH_REQUIRED`), pausing addon installation pending interactive sign-in; stock Stremio Desktop, Nuvio Mobile, Nuvio Android TV, and deployed Cloudflare Workers Free CPU p50/p95 telemetry remain pending post-deployment verification.

## Automated checks

- `npm run typecheck` (`cf workers types && tsc --noEmit && tsc --project tsconfig.browser.json`) — passed (`0` errors).
- `npm run lint` (`vp lint src tests`) — passed (`0` warnings, `0` errors).
- `npm test` — `34/34` fixture tests passed (`v0.2.0` `/api/health` + manifest version, auth, `OPTIONS`/`HEAD`, manifest `logo`/`background` branding URLs, dynamic catalogs, compressed config paths, segregated `Anime Movies` & `Anime Series` coalesced search, legacy search route fallback, cross-ID `tmdb:` match, `app_extras`/`links`/`trailers`, safe decorated-poster fallback, SSRF blocking, ignoring customization overrides in favor of AIO-first ordering & automatic charms, page-1 search ranking vs `skip` preservation, backup movie + catalog recovery, Primary `429`/outage per-scope cooldown fast-failover across `movie` meta + matching `movie`/`series` discovery & search catalogs + short `30s/90s` emergency TTL recovery, Primary-vs-Backup `aioParity` verification without leaking custom URLs/titles, `X-Frame-Options: DENY` API security headers, cross-host `AIOMETADATA_BACKUP_ORIGIN` failover + series guard, 1,410-episode One Piece check, `tmdb:`-only backup & `anime`-typed AniSync acceptance, long compressed token routing, AES-256-GCM tag & canonical base64url trailing-bit tamper rejection, AIOMetadata deduplication & catalog ordering, ongoing episode placeholder pruning, and midnight rollover + SWR `ctx.waitUntil` caching).
- `npm run build` (`cf build`) and `npx cf deploy --prebuilt --dry-run` — passed (`62.90 kB` Worker bundle / `16.80 kB` gzip, `18` static asset files including `robots.txt`, `sitemap.xml`, and `llms.txt` / `61.43 KiB` upload, `4` bindings verified).
- Earlier Chrome CDP checks verified live interactive `u2.` setup flow and `meta/movie/tt1375666` + `meta/series/kitsu:244`; latest headless browser verification confirmed clean `1440x900` & `375x812` rendering after removing catalog customization (`0` console/network errors).
