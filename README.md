<div align="center">
  <img src="assets/brand/unifiedmeta-symbol.svg" alt="UnifiedMeta logo" width="88" height="88">

  <h1>UnifiedMeta</h1>

  <p>UnifiedMeta combines your configured AIOMetadata and AniSync catalogs and metadata into one installable Stremio-compatible addon. It runs on Cloudflare Workers Free and works with Nuvio's addon integration.</p>

  <p>
    <a href="https://uni-metadata-sync.newkid.workers.dev/">Open hosted setup</a> ·
    <a href="docs/ARCHITECTURE.md">Architecture</a> ·
    <a href="docs/COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026">Phone benchmarks</a> ·
    <a href="#deploying-to-cloudflare-workers-free">Deploy your own instance</a>
  </p>

  <p>
    <a href="docs/HANDOFF.md"><img src="https://img.shields.io/badge/version-0.6.0-176357?style=flat-square" alt="Version 0.6.0"></a>
    <a href="https://github.com/Biraj2004/UNI-Metadata-Sync/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Biraj2004/UNI-Metadata-Sync/ci.yml?branch=main&style=flat-square&label=CI" alt="CI status"></a>
    <a href="tests/gateway.test.mjs"><img src="https://img.shields.io/badge/tests-92%20passing-176357?style=flat-square" alt="92 passing tests"></a>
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

### Optional external posters

Use the Posters+ setup shortcut to generate your own poster pattern. The setup form accepts an HTTPS template with a title placeholder such as `{id}`, `{imdb_id?}`, or `{tmdb_id?}`. Leave the field blank to use AIOMetadata and AniSync artwork directly.

When you enable this option, eligible cards request the signed `/poster` route first (`PUBLIC_POSTER_LIMIT`). Embedded poster API keys are sealed in the install token and stripped from emitted image URLs, and UnifiedMeta redirects via HTTP `302` to the original AIOMetadata or AniSync poster if the custom request fails, times out (`4.5 s`), or returns a known `"Unknown Title"` placeholder. Keep **`ANIME SOURCE`** and **`ANIME PROVIDER SOURCE`** aligned (for example both `TVDB`, `psa=tvdb&apa=tvdb`) if using Posters+, and omit `Text` from `Logo Priority` if you prefer untitled textless covers over fallback text overlays. Keep custom artwork opt-in when fastest cold 5G loading is the priority. [Poster measurements](docs/COMPATIBILITY-REPORT.md#custom-poster-url-benchmark-and-fallback--14-december-2026) · [Final Posters+ & client audit](docs/COMPATIBILITY-REPORT.md#final-posters-tvdb-vs-fanart-client-library-parity--code-audit--14-december-2026)

## What UnifiedMeta does

- Forwards AIOMetadata movie and TV catalogs first, then AniSync discovery, separate Anime Series and Anime Movies search, and any enabled watchlists. It preserves supported extras and pagination.
- Validates title identities, keeps native episode IDs, and reconciles filler, mixed, and recap labels across verified episode matches. Fixes apply to verified cases such as the Black Clover OVA collision.
- Uses Backup for matching catalogs and eligible movies. Regular TV episode lists keep Primary ownership, with an exact-roster exception for Tomodachi Game.
- Uses tenant-scoped caching and bounded recovery for slow providers. Safe provider artwork and existing badges are retained where available. Clients fetch images from their artwork hosts.

Existing clients and addons handle playback, streams, watch progress, and tracker synchronization. [Routing and cache behavior](docs/ARCHITECTURE.md)

<p align="center">
  <img src="assets/diagrams/architecture-overview.svg" alt="Provider ownership, request routing, caching, and video ID preservation" width="900">
</p>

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
