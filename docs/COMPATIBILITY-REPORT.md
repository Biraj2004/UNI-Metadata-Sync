# Compatibility report

Checked locally on 7 December 2026. UnifiedMeta ran with `cf` 1.0.0-rc.7 (`workerd`), Vite+ 1.4.0, `@tailwindcss/vite` 4.3.5, and Node.js 24.22.1. Reference checkouts (`NuvioWebEnhanced` and `nuvio-google-search`) were not modified.

## Gateway and configured upstreams

`npm run test:live` tested `/api/health`, the single-tenant gateway (`51` catalogs), and the public 3-link `/api/inspect` (`69` discovered catalogs) + `/api/setup` (`u2.` token, `54` active catalogs) endpoints against live configured upstreams (`AIOMetadata v4.2.3` primary and backup, `AniSync v1.5.3`).

All 22 metadata routes returned HTTP 200 with client-scoped `Cache-Control: private, max-age=..., stale-while-revalidate=...` (`90s/300s` for ongoing/recent titles, `600s/1800s` for completed titles), exact `meta.id` and `type` parity, poster/background/thumbnail parity, and filler tag preservation. Ongoing shows automatically trimmed synthetic unannounced trailing placeholder stubs while keeping aired, announced, and next TBA preview slots:

| Route | Source | Raw Videos | Kept Videos | Fillers Kept | Observation |
|---|---|---:|---:|---:|---|
| One Piece `kitsu:12` | AniSync | 1410 | 1181 | 97 | Kept `1..1180` released + `Episode 1181` TBA slot; pruned `229` unannounced stubs (`private, max-age=90`) |
| One Piece `tt0388629` | AIOMetadata | 1410 | 1181 | 0 | Kept `1..1180` released + `Episode 1181` TBA slot (`79 KB` saved) |
| Detective Conan `kitsu:210` | AniSync | 1585 | 1224 | 549 | Kept `1..1222` aired + `1223` Dec 12 announced + `1224` TBA slot; pruned `361` synthetic stubs |
| Detective Conan `tt0131179` | AIOMetadata | 1585 | 1226 | 0 | Kept `1..1225` (including Thirty-One Island parts 1–3) + `1226` TBA slot; pruned `359` synthetic stubs (`100 KB` saved) |
| Bleach `kitsu:244` | AniSync | 366 | 366 | 162 | Finished series untouched; `162` filler labels preserved (`private, max-age=600`) |
| Naruto `kitsu:11` / Shippuden `kitsu:1555` | AniSync | 220 / 500 | 220 / 500 | 89 / 201 | Finished series untouched; all filler labels intact |

All 10 tested live catalogs (`tmdb.trending` `344 ms` -> `18 ms`, `mdblist.126135` `358 ms` -> `21 ms`, `search.series` & `anisync_search` for Bleach, One Piece, and Detective Conan ranking exact matches `#1` in `114–220 ms` cold / `16–18 ms` warm, plus `anisync_schedule` Monday) matched expected counts and AIOMetadata-before-AniSync ordering with zero duplicates.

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
- `npm test` — `32/32` fixture tests passed (auth, `OPTIONS`/`HEAD`, `/api/health`, manifest `logo`/`background` branding URLs, dynamic catalogs, compressed config paths, cross-ID `tmdb:` match, `app_extras`/`links`/`trailers`, safe decorated-poster fallback, SSRF blocking, `/api/inspect` + `u2.` customization round-trip, page-1 search ranking vs `skip` preservation, backup movie + catalog recovery, cross-host `AIOMETADATA_BACKUP_ORIGIN` failover + series guard, 1,410-episode One Piece check, `tmdb:`-only backup & `anime`-typed AniSync acceptance, long compressed token routing up to `7,600` chars, AES-256-GCM tag & canonical base64url trailing-bit tamper rejection, `400 token_too_large`, AIOMetadata deduplication & catalog ordering, ongoing episode placeholder pruning, and midnight rollover + SWR `ctx.waitUntil` caching).
- `npm run build` (`cf build`) and `npx cf deploy --dry-run` — passed (`59.09 kB` Worker bundle / `16.16 kB` gzip, `15` static asset files, `4` bindings verified).
- End-to-end live Chrome CDP setup test verified full interactive workflow in-browser: inspecting `51` base catalogs, opting into AniSync watchlists, renaming & reordering a catalog (`44px` touch buttons/inputs), zero mobile horizontal overflow across open `#catalog-panel` & `#install-result` at `375x812`, minting a live `u2.` install URL (`54` active catalogs), and fetching `meta/movie/tt1375666` (`200`) + `meta/series/kitsu:244` (`366` videos) cleanly with zero console or network errors.
