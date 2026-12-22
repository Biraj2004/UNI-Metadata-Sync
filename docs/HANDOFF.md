# Maintainer handoff

Updated 23 December 2026.

## Current release

- Version **0.6.0** (`main` deployed at `/api/health` -> `200`, `setupReady: true`, `typecheck`, `lint`, `93/93` tests, and `cf build` green; pending release includes fail-closed AniSync `/manifest.json` `503` + `15 min` grace warming in `src/index.ts`). Optimization & custom-poster verification milestone complete: runtime optimization baseline in [`9300eff`](https://github.com/Biraj2004/UNI-Metadata-Sync/commit/9300eff), optional custom posters in [`f66c87e`](https://github.com/Biraj2004/UNI-Metadata-Sync/commit/f66c87e), and per-install poster key isolation/fallback hardening in [`d96bc84`](https://github.com/Biraj2004/UNI-Metadata-Sync/commit/d96bc84). [Hosted setup](https://uni-metadata-sync.newkid.workers.dev/) · [Health](https://uni-metadata-sync.newkid.workers.dev/api/health)
- Poster templates remain opt-in (`poster` blank by default). The Worker binds HMAC-signed `/poster` URLs and L2 edge cache keys to the installation, strips embedded keys from emitted image URLs, and redirects (`302`) to safe AIOMetadata/AniSync artwork on upstream failure, `4.5 s` timeout, `> 4 MiB`, rate limit, or `"Unknown Title"` placeholder hashes.
- Live verification on the active `u2.` install (`psa=tvdb&apa=tvdb`, `lp=native_if_original,native,english,original&ol=en`, `Text` off) confirmed `HTTP 200/200` posters (`71–1,327 ms` cold → `74–260 ms` warm edge cache) and exact `TVDB` ↔ `Anime` poster parity (*Bleach*, *One Piece*, *Black Clover*, *ERASED*) while keeping multi-cour separation (*TYBW*, *AoT S3*) and clean *One Piece* film artwork (*3D2Y*, *Strong World*, *Gold*, *Movie 1*). Omitting `Text` intentionally keeps genuinely textless covers without graphic logos blank rather than stamping overlay text. Default provider CDNs remain faster on cold 5G mobile web/native loads. [Poster architecture](ARCHITECTURE.md#optional-custom-posters) · [Final audit & benchmarks](COMPATIBILITY-REPORT.md#airtel-5g-phone-and-posters-artwork-audit--14-december-2026)

## Phone and client results

- On the same Android phone, physical Airtel 5G, physical Wi-Fi, and a simulated slow browser link completed all 120 JSON requests. Overall medians were 337 ms, 88 ms, and 891 ms. All 27 direct poster samples loaded.
- **Cross-route Library/Watched client boundary (verified on `com.nuvio.app` `1.0.1` over Airtel 5G & client sources):** UnifiedMeta returns identical `imdb_id`, `tmdbId`, `ids`, and ordered video IDs across `TVDB` and `Anime` routes (*ERASED* `12` eps `kitsu:11110:1..12`; *Bleach* `366` eps `kitsu:244:1..366`), so episodes and streams match. `NuvioMobile` (`LibraryLocalState` / `MetaDetails.toLibraryItem`) stores and checks `Add to Library` strictly by `meta.id` (`series:tt5249462` saved ≠ `series:kitsu:11110` unsaved), whereas `NuvioWebEnhanced` matches `Add to Library` across `imdbId`/`tmdbId` (`matchesLibraryItem`) while scoping `WatchedControl` to `[movie.id]` when addon episodes are enabled. Leave UnifiedMeta native IDs intact per [AGENTS.md](../AGENTS.md).
- On the simulated slow link, One Piece needed 6.3–6.6 seconds at the median, mostly for body transfer. Nuvio Web returned search cards while the sampled posters remained pending after 33 seconds. These data support investigating artwork delivery and transfer before changing gateway deadlines. [Benchmark](COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026)
- Nuvio Android can choose a different provider for details when addons advertise overlapping IDs. An overlapping provider reproduced the Tomodachi Game filename and duplicate-episode symptoms. Diagnose source selection before changing gateway mappings. [Client evidence](COMPATIBILITY-REPORT.md#tomodachi-game-android-provider-selection--14-december-2026)

## Resume work

1. **Current status:** Optimization and custom-poster audit complete for `0.6.0`. No open gateway code changes pending. Read [repository instructions](../AGENTS.md) and [architecture](ARCHITECTURE.md) before future work.
2. Rotate `PUBLIC_SETUP_KEY` in Cloudflare Secrets (or upstream AIOMetadata/AniSync/Posters+ keys on their dashboards) if any temporary `u2.` install URL or key was shared outside private storage.
3. Run the relevant [local and live checks](LOCAL-TESTING.md) before any future runtime edit; physical 4G, Jio/Vi SIMs, packet loss, and stock Stremio / Android TV checks remain open if broader hardware testing is desired later. [Release checks](IMPLEMENTATION-PLAN.md#release-checks)
4. Record new evidence in the [compatibility report](COMPATIBILITY-REPORT.md) and keep credentials out of docs and commits.

### Milestone — Uniform episodic `+1 TBA` pruning, UTC offset fix & placeholder thumbnail stripping

- `src/protocol.ts`:
  - Extended `pruneUnreleasedPlaceholders` to all episodic metadata (`series` and `anime`, not only anime), keeping `videos` intact for completed shows without trailing unannounced/future slots and guarding Season 0 specials plus old (`>365d`) completed shows against false pruning.
  - Stopped granting `+24h` future grace (`airedCutoff`) to overview-less generic placeholders (`Episode N`, `TBA`, `Untitled`), eliminating UTC-shifted leakages (e.g., `18:30:00.000Z` midnight-IST releases) while collapsing future/synthetic tails strictly to aired episodes + `1` upcoming/TBA slot (or `1` premiere slot when an un-aired Season 1 lists multiple generic future entries).
  - Stripped known upstream placeholder episode thumbnail paths (`/missing_thumbnail.*`, `/no_thumbnail.*`, `/default_thumbnail.*`, `/placeholder_thumbnail.*`, `/episode_placeholder.*`) inside `optimizeArtworkUrl` / `safeArtworkUrl` with `0` extra network requests.
- Verification & performance (local Node v24.22.1 + `cf dev` at `0.6.0`):
  - `npm run typecheck`, `npm run lint` (`0` warnings/errors), `npm test` (`94/94` pass), `npm run build` (`196.41 kB` bundle / `47.41 kB` gzip), and `npx cf deploy --dry-run` (`191.81 KiB` upload / `46.10 KiB` gzip) all pass.
  - Microbenchmarks: `0.0756 ms` avg CPU (`50.1%` JSON reduction) on a 16-episode UTC-shifted ongoing series, `0.3641 ms` (`38.4%` JSON reduction + placeholder PNG avoidance) on a 100-episode series, and `5.5276 ms` on a 1,410-episode anime roster (within the 10 ms Free Worker CPU budget).
  - Live sanitized check via local Worker: `Dhai Chaal` (`tt41496092`) trimmed to `13` videos (`12` aired + `Ep 13` next slot, `0` placeholder thumbs, `17 ms` warm), `Campus Beats` (`75` videos, `17 ms` warm) and `Mirzapur` (`30` videos, `17 ms` warm) preserved cleanly. In `npm run test:live`, `78/79` checks passed (`tmdb:73223` rotated off live `tmdb.trending` page 1).
- Pending explicit user approval: `npx cf deploy` to publish the updated Worker to production.

### Milestone — Zero-extra-request Kitsu episode thumbnail sharing & placeholder hardening

- `src/protocol.ts`, `src/index.ts`, `tests/gateway.test.mjs`:
  - Broadened `placeholderThumbnailPattern` to strip `/missing/` and `missing*.png`/`no_image.*` paths.
  - Added `extractKitsuThumbnails` and `applyKitsuThumbnails` inside `fetchAnimeAnnotationTags` / `syncAnimeAnnotations` (`ann:v2` cache namespace) to backfill missing `video.thumbnail` fields from the already-fetched sibling provider (`AIOMetadata` ↔ `AniSync`) strictly on exact `kitsu:<id>:<ep>` IDs without overwriting existing valid stills, adding subrequests, or altering posters/catalogs/playback IDs.
  - Verified cleanly locally (`npm run typecheck`, `npm run lint` with `0` warnings/errors across `9` files, `npm test` `95/95` passing, `npm run build` `198.24 kB` / `47.69 kB` gzip, and `npx cf deploy --dry-run` `193.59 KiB` / `46.38 KiB` gzip).

Earlier rollout and rollback details are in the [compatibility report](COMPATIBILITY-REPORT.md) and Git history. [Phase 0 research](RESEARCH.md) preserves the original upstream evidence.
