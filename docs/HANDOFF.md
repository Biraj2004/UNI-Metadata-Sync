# Maintainer handoff

Updated 14 December 2026.

## Current release

- Version **0.6.0**. Runtime revision [`9300eff`](https://github.com/Biraj2004/UNI-Metadata-Sync/commit/9300eff) passed GitHub CI and Cloudflare Workers Builds. `main` is the production branch. [Hosted setup](https://uni-metadata-sync.newkid.workers.dev/) · [Health](https://uni-metadata-sync.newkid.workers.dev/api/health)
- Added optional custom external poster URL support (`index.html`, `src/setup-page.ts`, `src/install.ts`, `src/poster.ts`, `src/index.ts`): users can optionally paste a custom poster template (e.g. Posters+ or RPDB) during setup—sealed inside the encrypted `u2.` token—or leave it blank to keep default AIOMetadata/AniSync posters. When configured, `/<install-key>/poster` (and `/poster` for single-tenant dev) edge-caches verified poster images in `caches.default`, maps `anime` to `series`, skips unsupported IDs/square shapes, and falls back (`302`) to default provider posters on errors, timeouts, or `"Unknown Title"` placeholders.
- Latest local verification passed `typecheck`, `lint`, `92/92` automated tests, `cf build`, `cf deploy --dry-run`, full live configured-provider suite (`npm run test:live`), headless Chrome setup/poster benchmarks across `320px–1440px` and `700 ms / 256 kbps`, and `NuvioWebEnhanced` (`localhost:3000`) search poster rendering. [Verification details](COMPATIBILITY-REPORT.md#custom-poster-url-benchmark-and-fallback--14-december-2026)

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
