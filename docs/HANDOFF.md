# Maintainer handoff

Updated 14 December 2026.

## Current release

- Version **0.6.0**. `main` is the production branch. The physical-phone baseline used [`9300eff`](https://github.com/Biraj2004/UNI-Metadata-Sync/commit/9300eff). Optional custom posters were introduced in [`f66c87e`](https://github.com/Biraj2004/UNI-Metadata-Sync/commit/f66c87e). [Hosted setup](https://uni-metadata-sync.newkid.workers.dev/) · [Health](https://uni-metadata-sync.newkid.workers.dev/api/health)
- Poster templates remain opt-in. The Worker binds signed poster requests and cache entries to the installation, preserves encoded values, and redirects to safe provider artwork on custom fetch failure. Physical Airtel 5G tests across Brave Mobile Web and Nuvio Android `1.0.1` confirmed Default provider artwork loads faster on cold/web searches while custom Posters+ adds `apa=fanart` (`uoa=1`) and `text`-free `lp` trade-offs. Catalog and metadata routing stay with the configured upstreams. [Poster architecture](ARCHITECTURE.md#optional-custom-posters) · [Phone & artwork evidence](COMPATIBILITY-REPORT.md#airtel-5g-phone-and-posters-artwork-audit--14-december-2026)
- Local Chromium decoded all six custom samples on the slow profile, while the default provider's One Piece image hit the 30-second deadline. Default artwork was faster across physical Airtel 5G Brave Mobile Web (`158 ms` vs `461 ms` image decode; `2,089 ms` vs `3,907 ms` One Piece first row) and cold Nuvio Android (`1,305 ms` vs `4,541 ms` One Piece; `3,090 ms` vs `6,047 ms` Black Clover). [Benchmark and verification](COMPATIBILITY-REPORT.md#custom-poster-url-benchmark-and-fallback--14-december-2026)

## Phone and client results

- On the same Android phone, physical Airtel 5G, physical Wi-Fi, and a simulated slow browser link completed all 120 JSON requests. Overall medians were 337 ms, 88 ms, and 891 ms. All 27 direct poster samples loaded.
- On the simulated slow link, One Piece needed 6.3–6.6 seconds at the median, mostly for body transfer. Nuvio Web returned search cards while the sampled posters remained pending after 33 seconds. These data support investigating artwork delivery and transfer before changing gateway deadlines. [Benchmark](COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026)
- Nuvio Android can choose a different provider for details when addons advertise overlapping IDs. An overlapping provider reproduced the Tomodachi Game filename and duplicate-episode symptoms. Diagnose source selection before changing gateway mappings. [Client evidence](COMPATIBILITY-REPORT.md#tomodachi-game-android-provider-selection--14-december-2026)

## Resume work

1. Read [repository instructions](../AGENTS.md), [architecture](ARCHITECTURE.md), and the [implementation plan](IMPLEMENTATION-PLAN.md). Check the tree, branch, and remote. Local context files, when present, contain project history and observations.
2. Run the relevant [local and live checks](LOCAL-TESTING.md). Use the configured manifests only through ignored local variables and Worker secrets. Keep both reference repositories read-only.
3. For a runtime change, compare exact metadata and episode IDs, then measure the affected paths on a phone. Physical 4G, Jio and Vi, packet loss, and stock Stremio and TV-client checks remain open. [Release checks](IMPLEMENTATION-PLAN.md#release-checks)
4. Record new evidence in the [compatibility report](COMPATIBILITY-REPORT.md). Keep this handoff short and link to the detailed result.

Earlier rollout and rollback details are in the [compatibility report](COMPATIBILITY-REPORT.md) and Git history. [Phase 0 research](RESEARCH.md) preserves the original upstream evidence.
