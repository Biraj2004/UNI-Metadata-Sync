# Compatibility report

Checked locally on 7 December 2026. UnifiedMeta ran with `cf` 1.0.0-rc.7 (`workerd`), Vite+ 1.4.0, `@tailwindcss/vite` 4.3.5, and Node.js 24.22.1. Reference checkouts (`NuvioWebEnhanced` and `nuvio-google-search`) were not modified.

## Gateway and configured upstreams

`npm run test:live` tested `/api/health`, the single-tenant gateway (`51` catalogs), and the public 3-link `/api/inspect` (`69` discovered catalogs) + `/api/setup` (`u2.` token, `54` active catalogs) endpoints against live configured upstreams (`AIOMetadata v4.2.3` primary and backup, `AniSync v1.5.3`).

All 19 metadata routes returned HTTP 200 with `cache-control: private, no-store`, exact `meta.id` and `type` parity, identical ordered video IDs, season/episode fields, poster/background URLs, thumbnail counts, and filler tag counts:

| Route | Source | Videos | Thumbnails | Filler | Observation |
|---|---|---:|---:|---:|---|
| Inception `tt1375666` | AIOMetadata | 0 | 0 | 0 | Movie with poster & background |
| Inception `tmdb:27205` | AIOMetadata | 0 | 0 | 0 | Cross-ID match (`meta.id = tt1375666`) verified |
| Breaking Bad `tt0903747` | AIOMetadata | 80 | 80 | 0 | Seasons 0–5 preserved (vs. Backup's 67 episodes, guarding series lock) |
| Money Heist `tt6468322` | AIOMetadata | 42 | 42 | 0 | Regular season/special order preserved |
| Doctor Who (2005) `tt0436992` | AIOMetadata | 322 | 322 | 0 | Seasons 0–13 preserved |
| Bleach `tt0434665` | AIOMetadata | 366 | 366 | 0 | IMDb title ID with upstream Kitsu episode IDs |
| Bleach `kitsu:244` | AniSync | 366 | 366 | 162 | Continuous Kitsu episode list with 162 filler labels preserved |
| TYBW first cour `kitsu:43078` | AniSync | 13 | 13 | 0 | Separate sequel cour |
| TYBW second cour `kitsu:46903` | AniSync | 13 | 13 | 0 | Separate sequel cour |
| TYBW recap `kitsu:48914` | AniSync | 1 | 1 | 0 | Separate recap entry |
| One Piece `kitsu:12` | AniSync | 1410 | 1410 | 97 | Full 1,410-episode list (`~694 KB` projected) preserved |
| Mugen Train film `kitsu:42586` | AniSync | 1 | 1 | 0 | Native movie with single video ID |
| Mugen Train TV `kitsu:45249` | AniSync | 7 | 7 | 0 | Separate TV recut arc |
| Entertainment District `kitsu:44081` | AniSync | 11 | 11 | 0 | Separate TV arc |
| Attack on Titan `kitsu:7442` | AniSync | 25 | 25 | 0 | Native entry preserved |
| Naruto `kitsu:11` | AniSync | 220 | 220 | 89 | Continuous episodes with 89 filler labels |
| Naruto Shippuden `kitsu:1555` | AniSync | 500 | 500 | 201 | Continuous episodes with 201 filler labels |
| Hunter x Hunter (2011) `kitsu:6448` | AniSync | 148 | 148 | 0 | Distinct from 1999 adaptation |
| FMA: Brotherhood `kitsu:3936` | AniSync | 64 | 64 | 1 | Distinct from 2003 adaptation |

All 6 tested live catalogs (`tmdb.trending` 18 items, `mdblist.126135` 50 items, `search.series` Bleach 7 items, `anisync_search` Bleach 16 items and `skip=20` 2 items, `anisync_schedule` Monday 40 items) matched direct upstream order and item counts.

## Setup website & browser responsiveness

Tested `http://127.0.0.1:8787/` in Chromium across Desktop (`1440x900`), Tablet (`768x1024`), and Mobile (`375x812`) viewports:

- Zero console/CSP errors and zero failed network requests across static assets (`/`, `/brand-mark.svg`, `/favicon.svg`, `/site.webmanifest`, CSS/JS modules).
- Zero horizontal overflow at `1440x900`, `768x1024`, and `375x812`; single-line mobile header links (`Why`, `How it works`, `Credits`); form positioned above routing reference on mobile/tablet while keeping desktop 2-column layout.
- Verified `#credits` section (`AIOMetadata`, `AniSync`, `Stremio & Nuvio`, `ID Research & Stack`), flush dark-pine Creator & Maintainer card (`Biraj Sarkar` / `@Biraj2004`, top `1994.71 px`, bottom `2456.30 px`, engineered `.btn--dark-primary`/`.btn--dark-secondary` pills), and colophon footer (`Source`, `AGPL-3.0`, `Privacy`, `Terms`, `Security`, `Credits`).
- Verified engineered button system (`src/setup-page.css`, `index.html`, `src/setup-page.ts`): single-row desktop action alignment (`Create install link`, `Customize catalogs`, `Show links` at `y = 653.4 px`, `h = 45 px`), exact pill optical compensation (`padding-inline: 15.75 px / 19.51 px`), zero button-width shift under `data-loading="true"` (`168.64 px` & `182.47 px` unchanged), `Show/Hide` SVG eye toggle, automatic single-primary CTA demotion when `#catalog-panel` opens, and `36 px` icon-only arrow buttons with `44 px` non-overlapping hit areas and boundary disabled states.
- Verified pre-configuration disclaimer visibility, duplicate Primary/Backup detection (`aria-invalid="true"`), and SSRF loopback rejection (`HTTP 400` inline error on `primary`).

## Nuvio Web Enhanced & open client checks

- Earlier local Chromium guest-mode run against `NuvioWebEnhanced` (`localhost:3000`, Next.js 16.4.6) installed the local gateway manifest via **Addons** and opened all 10 sampled movie/series/anime detail dialogs cleanly (`Bleach` native filler labels, `Breaking Bad` Specials + Seasons 1–5, `TYBW` cours/recap, `Mugen Train` movie/TV). Re-testing after public `u2.` install URL deployment is recommended on the live HTTPS workers.dev origin.
- Installed stock Stremio Desktop/Web, Nuvio Mobile, Nuvio Android TV, and deployed Cloudflare Workers Free CPU p50/p95 telemetry remain pending post-deployment checks (not tested locally where HTTPS/LAN client access is unavailable).

## Automated checks

- `npm run typecheck` (`cf workers types && tsc --noEmit && tsc --project tsconfig.browser.json`) — passed (`0` errors).
- `npm run lint` (`vp lint src tests`) — passed (`0` warnings, `0` errors).
- `npm test` — `28/28` fixture tests passed (auth, `OPTIONS`/`HEAD`, `/api/health`, manifest `logo`/`background` branding URLs, dynamic catalogs, compressed config paths, cross-ID `tmdb:` match, `app_extras`/`links`/`trailers`, safe decorated-poster fallback, SSRF blocking, `/api/inspect` + `u2.` customization round-trip, page-1 search ranking vs `skip` preservation, backup movie + catalog recovery, series guard, 1,410-episode One Piece check, `tmdb:`-only backup & `anime`-typed AniSync acceptance, long compressed token routing up to `7,600` chars, AES-256-GCM tamper rejection, and `400 token_too_large`).
- `npm run build` (`cf build`) and `npx cf deploy --dry-run` — passed (`48.93 kB` Worker bundle / `13.50 kB` gzip, `19` static asset files, `4` bindings verified).
- End-to-end live Chrome CDP setup test verified full interactive workflow in-browser: inspecting `51` base catalogs, opting into AniSync watchlists, renaming & reordering a catalog (`44px` touch buttons/inputs), zero mobile horizontal overflow across open `#catalog-panel` & `#install-result` at `375x812`, minting a live `u2.` install URL (`54` active catalogs), and fetching `meta/movie/tt1375666` (`200`) + `meta/series/kitsu:244` (`366` videos) cleanly with zero console or network errors.
