<div align="center">
  <img src="assets/brand/unifiedmeta-symbol.svg" alt="UnifiedMeta logo" width="88" height="88">

  <h1>UnifiedMeta</h1>

  <p>UnifiedMeta combines your configured AIOMetadata and AniSync catalogs and metadata into one installable Stremio-compatible addon. It runs on Cloudflare Workers Free and works with Nuvio's addon integration.</p>

  <p>
    <a href="https://uni-metadata-sync.newkid.workers.dev/">Open hosted setup</a> ·
    <a href="https://github.com/Biraj2004/Unified-Poster--Addon">Pair UnifiedPoster</a> ·
    <a href="docs/ARCHITECTURE.md">Architecture</a> ·
    <a href="docs/COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026">Phone benchmarks</a> ·
    <a href="#deploying-to-cloudflare-workers-free">Deploy your own instance</a>
  </p>

  <p>
    <a href="docs/HANDOFF.md"><img src="https://img.shields.io/badge/version-0.6.0-176357?style=flat-square" alt="Version 0.6.0"></a>
    <a href="https://github.com/Biraj2004/UNI-Metadata-Sync/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Biraj2004/UNI-Metadata-Sync/ci.yml?branch=main&style=flat-square&label=CI" alt="CI status"></a>
    <a href="tests/gateway.test.mjs"><img src="https://img.shields.io/badge/tests-95%20passing-176357?style=flat-square" alt="95 passing tests"></a>
    <a href="https://uni-metadata-sync.newkid.workers.dev/"><img src="https://img.shields.io/badge/Cloudflare-Workers%20Free-F38020?style=flat-square&logo=cloudflareworkers&logoColor=white" alt="Cloudflare Workers Free"></a>
    <a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="Strict TypeScript"></a>
    <a href="package.json"><img src="https://img.shields.io/badge/Node.js-22%20%7C%2024%20%7C%2026-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22, 24, or 26"></a>
    <a href="docs/COMPATIBILITY-REPORT.md"><img src="https://img.shields.io/badge/clients-Stremio%20%26%20Nuvio-17373a?style=flat-square" alt="Stremio and Nuvio clients"></a>
    <a href="SECURITY.md"><img src="https://img.shields.io/badge/security-AES--256--GCM-17373a?style=flat-square" alt="Security policy"></a>
    <a href="PRIVACY.md"><img src="https://img.shields.io/badge/privacy-zero--DB-17373a?style=flat-square" alt="Zero-database privacy"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-176357?style=flat-square" alt="AGPL-3.0-or-later license"></a>
  </p>
</div>

## Install the addon

1. Configure **Primary AIOMetadata**, **Backup AIOMetadata**, and **AniSync** on their own setup pages. Bring the three generated `manifest.json` URLs to UnifiedMeta. Provider settings and API keys are managed on those original setup pages.
2. Use a different URL for Backup AIOMetadata and match your Primary settings, especially catalogs, metadata providers, and ID preferences. The setup parity check compares what the two manifests advertise. Identical declarations can still return different data.
3. Open [hosted setup](https://uni-metadata-sync.newkid.workers.dev/), paste the three links, and choose whether to include your configured AniSync watchlists. The watchlist checkbox starts enabled.
4. Generate the install URL. Use **Install in Stremio** or copy the HTTPS manifest URL into your client's addon settings. Keep the URL private. Anyone who has it can use it until it expires or access is revoked. [Privacy and revocation](PRIVACY.md#5-revocation--key-control)

Keep your existing installation available while you check search, catalogs, and details. If multiple installed addons answer the same title ID, the client can select a different provider for details. [Nuvio Android example](docs/COMPATIBILITY-REPORT.md#tomodachi-game-android-provider-selection--14-december-2026)

### Optional custom posters (Pair with UnifiedPoster)

Install **only UnifiedMeta** on your devices and optionally connect **[UnifiedPoster](https://github.com/Biraj2004/Unified-Poster--Addon)** (`$0` Cloudflare Workers Free artwork engine) in **Custom Poster URL** during setup:

```text
https://<your-unifiedposter-worker>.workers.dev/up1.<token>/poster?id={id}&tmdb_id={tmdb_id?}&imdb_id={imdb_id?}&type={type}&shape={shape}
```

- Leave `&fb=` omitted so `404` / `503` misses or the `4.5 s` timeout immediately fall back to native AIOMetadata/AniSync posters without stalling catalogs.
- **Why UnifiedPoster pairs cleanly:** Eliminates blank unlabelled covers (such as *Detective Conan*), filters mis-tagged `<3`-vote TMDB `"No Language"` IMAX/promo banners (*Infinity Castle*), keeps anime split cours on exact seasonal art (*Bleach: TYBW*), and serves compact `12–33 KB` edge-cached WebP art while reserving `90%` (`90,000 req/day`) of Cloudflare's Free quota for UnifiedMeta.
- If you prefer **Posters+** instead, use its setup shortcut and keep **`ANIME SOURCE`** and **`ANIME PROVIDER SOURCE`** aligned (for example both `TVDB`, `psa=tvdb&apa=tvdb`), omitting `Text` from `Logo Priority` for untitled covers. Leave the poster field blank for fastest cold 5G browsing with native artwork. [Poster measurements](docs/COMPATIBILITY-REPORT.md#custom-poster-url-benchmark-and-fallback--14-december-2026) · [Final Posters+ & client audit](docs/COMPATIBILITY-REPORT.md#final-posters-tvdb-vs-fanart-client-library-parity--code-audit--14-december-2026)

## What UnifiedMeta does (In plain English)

- **One clean addon instead of three:** Forwards AIOMetadata movie and TV catalogs first, then AniSync discovery, separate **Search - Anime Series** and **Search - Anime Movies** rows, and your opted-in watchlists while preserving extras and pagination.
- **Exact identities & anime parity:** Validates title IDs across IMDb/TMDB/TVDB/Kitsu, heals catalog OVA collisions (such as the *Black Clover* OVA hijack), reconciles `[Filler]`, `[Mixed]`, and `[Recap]` badges, and keeps native playback video IDs untouched.
- **No leaked upcoming TBA spam or fake episode thumbnails:** Trims un-aired generic `"Episode N"` / `"TBA"` placeholders uniformly across **both TV series and anime** (fixing UTC-shifted schedules such as `18:30:00.000Z` for IST midnight) down to aired episodes + **+1 upcoming/TBA slot**, never invents TBA rows on completed shows, strips fake `/missing_thumbnail.png` / `/missing/` URLs, and shares missing `kitsu:<id>:<ep>` episode stills from already-fetched sibling responses (`AIOMetadata` ↔ `AniSync`) with zero extra network calls.
- **Reliable on primary outages & mobile links:** Fails over matching catalogs and movies cleanly to Backup, serves cold/slow AniSync manifests from grace cache (`503` retry-after when truly uncached), and caches responses per tenant at Cloudflare's edge (`caches.default`).

Existing clients and addons handle playback, streams, watch progress, and tracker synchronization. [Routing and cache behavior](docs/ARCHITECTURE.md)

<p align="center">
  <img src="assets/diagrams/architecture-overview.svg" alt="Provider ownership, request routing, caching, and video ID preservation" width="900">
</p>

<details>
<summary><strong>More Visual Diagrams (Anime Cross-Route Parity, Mobile Resilience & Stateless Security)</strong></summary>

<p align="center">
  <img src="assets/diagrams/anime-cross-route-parity.svg" alt="Anime Cross-Route Parity across IMDb, TVDB, TMDB, and Kitsu" width="880">
</p>

<p align="center">
  <img src="assets/diagrams/mobile-resilience-timeline.svg" alt="Mobile Resilience and Grace Cache Timeline" width="880">
</p>

<p align="center">
  <img src="assets/diagrams/security-stateless-setup.svg" alt="Stateless AES-256-GCM Setup Security Model" width="880">
</p>

</details>

## Companion Nuvio Ecosystem

| Project | Role | Cloudflare Usage | Link |
| --- | --- | --- | --- |
| **UnifiedMeta (`this repository`)** | Unified AIOMetadata + AniSync gateway, native IDs, filler tags & `+1 TBA` guard | Primary Worker (`~90k` req/day headroom) | [Hosted setup](https://uni-metadata-sync.newkid.workers.dev/) |
| **[UnifiedPoster](https://github.com/Biraj2004/Unified-Poster--Addon)** | Logo-composited textless posters, transparent logos & cleaned `/thumbnail` stills | Optional Worker (`10k/d` cap, `$0` card-free) | [UnifiedPoster repo](https://github.com/Biraj2004/Unified-Poster--Addon) |
| **[Nuvio Web Enhanced](https://github.com/Biraj2004/nuvio-web-enhanced)** | Next.js web streaming client with SWR manifests, status badges & TMDB still backfill | `0%` (Vercel / browser) | [Live Web Client](https://nuvio-web-enhanced-rho.vercel.app/) |
| **[Nuvio for Google Search](https://github.com/Biraj2004/nuvio-google-search)** | One-click **Watch on Nuvio** shortcut across Google, DuckDuckGo & Brave Search | `0%` (MV3 Extension) | [Extension releases](https://github.com/Biraj2004/nuvio-google-search/releases) |

## What to expect on mobile

On one physical Android phone, the median across 40 JSON requests per condition was **337 ms on Airtel 5G**, **88 ms on Wi-Fi**, and **891 ms under simulated slow mobile conditions**. All 120 JSON requests succeeded. On the slow profile, One Piece took 6.3–6.6 seconds at the median, and two Nuvio Web searches showed result cards while their posters were still pending after 33 seconds. These are sample results for a specific route mix and connection profile. [Full timings and test limits](docs/COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026)

## Local development

Use Node.js 24.22 or later in the Node 24 line to match CI. Supported Node ranges are listed in [package.json](package.json).

```powershell
npm ci
Copy-Item .dev.vars.example .dev.vars
npm run dev
```

Open [localhost:8787](http://127.0.0.1:8787/). Set `PUBLIC_SETUP_KEY` in your ignored `.dev.vars` to enable setup. Use the local testing guide for configured-provider checks, client testing, and slow-link measurements. [Local testing](docs/LOCAL-TESTING.md)

## Deploying to Cloudflare Workers Free

The deployment uses one Worker, Static Assets, the Cache API, and built-in rate-limit bindings. The repository pins the Cloudflare `cf` CLI. [Cloudflare Worker limits](https://developers.cloudflare.com/workers/platform/limits/)

1. Run the local checks and confirm that the bundle packages.

   ```powershell
   npm run typecheck
   npm run lint
   npm test
   npm run build
   npx cf deploy --dry-run
   ```

2. For a manual deployment, authenticate with `npx cf auth login` and run `npx cf deploy`. If you connect your repository to Cloudflare Workers Builds instead, use `npx cf build` as the build command and `npx cf deploy --prebuilt` as the deploy command.
3. In the Worker dashboard, open **Settings → Variables and Secrets** and create a Secret named `PUBLIC_SETUP_KEY`. Generate a 64-character hexadecimal value with:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

4. Check `/api/health` on your deployment for `ok: true` and `setupReady: true`. Create a private test installation, then check the manifest and a catalog before sharing the setup page. [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [Local and live checks](docs/LOCAL-TESTING.md)

### Environment bindings

| Binding | Purpose |
| --- | --- |
| `PUBLIC_SETUP_KEY` | Required for public setup and sealed install URLs. Keep the same secret across compatible deployments to keep existing installations valid. |
| `PUBLIC_AIO_ORIGINS`, `PUBLIC_ANI_ORIGINS` | Optional comma-separated HTTPS origin allowlists. Empty or `*` permits public hosts that meet the provider URL rules. |
| `TMDB_API_KEY`, `MDBLIST_API_KEY` | Optional enrichment secrets for verified mappings and display fields. |
| `PUBLIC_SETUP_LIMIT`, `PUBLIC_INSTALL_LIMIT` | Configured rate limits for public setup and install requests. |
| `PUBLIC_POSTER_LIMIT` | Separate limit for uncached public custom-poster fetches. A rate-limited fetch uses the safe provider fallback when one exists. |
| `POSTER_URL_TEMPLATE` | Optional private development template for operator-token testing. Public installs opt in individually. |
| `INSTALL_TOKEN`, provider manifest URLs and origins | Private development bindings for the configured-provider checks. |
| `GATEWAY_TIMING` | Optional operator diagnostics for authenticated development requests. |

[Example local bindings](.dev.vars.example) · [Worker configuration](cloudflare.config.ts) · [Security and key rotation](SECURITY.md)

## Documentation

| I want to… | Read |
| --- | --- |
| Understand request routing, metadata validation, and recovery | [Architecture and contracts](docs/ARCHITECTURE.md) |
| Run tests or reproduce an issue | [Local testing](docs/LOCAL-TESTING.md) |
| See what was verified and on which clients | [Compatibility report](docs/COMPATIBILITY-REPORT.md) |
| Find current status and next release checks | [Maintainer handoff](docs/HANDOFF.md) |
| Understand how the project evolved | [Implementation plan](docs/IMPLEMENTATION-PLAN.md) · [Phase 0 research](docs/RESEARCH.md) |
| Contribute or report a problem | [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) |
| Review terms, privacy, and attribution | [Terms](TERMS.md) · [Privacy](PRIVACY.md) · [Credits](CREDITS.md) · [License](LICENSE) |

Brand artwork and icon variants are in [assets/brand](assets/brand/). Web and addon artwork is in [public](public/). UnifiedMeta is maintained by Biraj Sarkar. [Maintainer and upstream credits](CREDITS.md)
