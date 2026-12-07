# Phase 1 compatibility report

Checked locally on 7 December 2026. UnifiedMeta ran with `cf` 1.0.0-rc.7 and the pinned local workerd runtime. Nuvio Web Enhanced ran Next.js 16.4.6 from revision `818a7ff`. The Google extension review used revision `75aa764`. Both reference checkouts were clean after testing.

## Gateway and configured upstreams

The private manifest returned HTTP 200 with 20 selected catalogs, one catalog resource and two meta descriptors for the supported types and prefixes. Both configured upstreams were sampled through their authorized local bindings. The configured AIOMetadata host reported v4.2.3 and the configured AniSync host reported v1.5.3.

HTTP 200 was observed from both the direct upstream and the gateway for each row. The ordered video IDs, season and episode fields, title ID and media type matched exactly. Each pair also retained the same poster and background URL and the same count of thumbnail references.

| Route | Source | Videos | Thumbnails | Observation |
|---|---|---:|---:|---|
| Inception `tt1375666` | AIOMetadata | 0 | 0 | Movie, with poster and background |
| Breaking Bad `tt0903747` | AIOMetadata | 80 | 80 | Numbered seasons and season-zero specials |
| Bleach `tt0434665` | AIOMetadata | 366 | 366 | IMDb title ID. Video IDs use the upstream's Kitsu episode IDs. |
| Bleach `kitsu:244` | AniSync | 366 | 366 | Continuous Kitsu episode list. 162 title/name values contained a filler label. |
| TYBW first cour `kitsu:43078` | AniSync | 13 | 13 | Separate title and video IDs |
| TYBW second cour `kitsu:46903` | AniSync | 13 | 13 | Separate title and video IDs |
| TYBW recap `kitsu:48914` | AniSync | 1 | 1 | Separate recap entry |
| Mugen Train film `kitsu:42586` | AniSync | 1 | 1 | Movie with native single-video ID |
| Mugen Train TV `kitsu:45249` | AniSync | 7 | 7 | Separate TV arc |
| Entertainment District `kitsu:44081` | AniSync | 11 | 11 | Separate TV arc |

The tested search and discovery requests preserved direct ordering, native IDs and per-item types. AIOMetadata trending movies returned 19 results and its Bleach series search returned seven. AniSync Bleach search returned 16 entries, including movies and series, with two entries at `skip=20`. The Monday release-calendar filter returned 40 entries. These counts are observations from one run.

## Nuvio Web Enhanced

In isolated Chromium guest mode, the normal **Addons** URL form installed the local manifest. The browser made real requests to the Worker for three search catalogs and all ten metadata routes in the table. Each selected title opened a details dialog. Both Bleach routes exposed one season. The native Kitsu route displayed a filler label after jumping to the corresponding episode. Breaking Bad exposed Specials and Seasons 1 through 5, rendered the Specials episode list when selected, and loaded its backdrop. The TYBW cours/recap and the Demon Slayer film/TV arcs opened separately. The movie dialogs rendered as movies, and catalog results remained in separate provider rows. Series dialogs displayed loaded artwork including episode thumbnails.

The source paths `src/lib/addons.ts` and `src/lib/catalogs.ts` in Nuvio govern manifest installation and search transport. `src/lib/addonMetadata.ts` and `src/lib/addonEpisodeState.ts` govern detail lookup, TMDB enrichment, and normalization/grouping. The browser restored prior results and the selected dialog from session storage after navigation. Clearing the isolated test session's search state gave a fresh request for each case. This is client behavior. The Google extension's `src/utils/protocol-launcher.js` and `src/content/nuvio-web.js` handle deep links and guarded Kitsu match selection. They supplied reference patterns and were left as-is.

Inception and the Mugen Train film loaded their search posters and dialog backdrops in a bounded image-decode check. The native Bleach backdrop loaded. Its search poster did not decode within the sample window. Direct AniSync and gateway catalog responses contained the same poster URL, background URL and poster shape on that card. The poster outcome remains a browser or image-delivery issue to investigate, with no gateway artwork difference observed for the card.

## Gates still open

- A fresh Stremio Web guest session reached the official Addons screen. Entering the loopback manifest in its search field did not produce an addon preview or a recorded Worker response. The check did not reach installation or metadata, so it does not identify a gateway defect. No existing Stremio profile was changed. Use the isolated stock desktop workflow in the [local testing guide](LOCAL-TESTING.md) for the next acceptance attempt.
- Installed Stremio clients, Nuvio Mobile/TV, and downstream playback identity acceptance require separate validation. Stremio steps are in the [local testing guide](LOCAL-TESTING.md).
- The local build was approximately 20 kB uncompressed. Deployed Worker CPU, p95 and account quota behavior remain unmeasured. Operations use one Free Worker with no database binding. No deployment was performed.
- The gateway caches only validated routing capabilities for 60 seconds per isolate. Configured metadata and catalog responses use private/no-store. If a provider becomes unavailable, its resources can drop from a fresh manifest and known resource requests fail safely. No equivalent-scope alternate route is assumed.
- Safe art is forwarded. Links or images exposing a profile credential are omitted. Specific decorated badge rendering was outside the browser sample. Correcting episode mappings or adding additional provider-specific catalog types belongs to later evidence-driven work.

## Automated checks

Typecheck, lint, 13 automated fixture tests, the local Cloudflare build and the opt-in live comparisons passed. The fixture suite covers typed catalog ID collisions, required extras, escaping, pagination, body size, auth, redirect handling, response validation, credential stripping and opt-in watchlist admission.
