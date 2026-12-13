<div align="center">

  <a href="https://github.com/Biraj2004/UNI-Metadata-Sync">
    <img src="assets/brand/unifiedmeta-symbol.svg" alt="UnifiedMeta logo" width="96" height="96" />
  </a>

  <h1>UnifiedMeta</h1>

  <p>
    <strong>Stateless Stremio &amp; Nuvio Metadata Gateway</strong><br />
    Unify pre-configured Primary AIOMetadata, distinct Backup AIOMetadata, and AniSync manifests into one encrypted installation URL.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Version-0.6.6-176357?style=flat-square" alt="Version: 0.6.6" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-176357?style=flat-square" alt="License: GNU AGPL-3.0" /></a>
    <img src="https://img.shields.io/badge/Runtime-Cloudflare%20Workers%20Free-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Workers Free" />
    <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript Strict" />
    <img src="https://img.shields.io/badge/Tailwind%20CSS-v4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
    <img src="https://img.shields.io/badge/Encryption-HKDF--SHA256%20%2B%20AES--256--GCM-17373a?style=flat-square" alt="HKDF-SHA-256 + AES-256-GCM" />
    <img src="https://img.shields.io/badge/Clients-Stremio%20%7C%20Nuvio-152c2e?style=flat-square" alt="Stremio and Nuvio Compatible" />
    <a href=".github/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Biraj2004/UNI-Metadata-Sync/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" /></a>
  </p>

  <p>
    <a href="#hosted-instance">Hosted Link</a> &middot;
    <a href="#why-unifiedmeta">Why UnifiedMeta</a> &middot;
    <a href="#how-it-works">How It Works</a> &middot;
    <a href="#deploying-to-cloudflare-workers-free">Deploy</a> &middot;
    <a href="CREDITS.md">Credits</a> &middot;
    <a href="PRIVACY.md">Privacy</a> &middot;
    <a href="TERMS.md">Terms</a> &middot;
    <a href="LICENSE">AGPL-3.0</a>
  </p>

  <p>
    <sub>
      Tags:
      <code>stremio</code> &middot;
      <code>stremio-addon</code> &middot;
      <code>nuvio</code> &middot;
      <code>aiometadata</code> &middot;
      <code>anisync</code> &middot;
      <code>anime-metadata</code> &middot;
      <code>cloudflare-workers</code> &middot;
      <code>tailwindcss-v4</code> &middot;
      <code>typescript</code> &middot;
      <code>aes-256-gcm</code> &middot;
      <code>metadata-gateway</code> &middot;
      <code>agpl-3-0</code>
    </sub>
  </p>

</div>

---

> **Important Pre-Configuration Notice:** UnifiedMeta **does not configure** AIOMetadata or AniSync manifests for you, supply third-party metadata API keys, or configure upstream providers. Configure your **Primary AIOMetadata**, an **identically configured Backup AIOMetadata** (same catalogs, metadata providers, ID prefixes, and settings on a different URL so there is zero ID mismatch on failover), and **AniSync** instances on their own dashboards first, then bring their generated `manifest.json` links to UnifiedMeta.

## Hosted Instance

UnifiedMeta is live on Cloudflare Workers Free:

| Surface | URL | Purpose |
|---|---|---|
| Public Setup Website | [`https://uni-metadata-sync.newkid.workers.dev/`](https://uni-metadata-sync.newkid.workers.dev/) | Verify and seal your 3 already-configured addon manifests into one `u2.` URL |
| Health Readiness | [`https://uni-metadata-sync.newkid.workers.dev/api/health`](https://uni-metadata-sync.newkid.workers.dev/api/health) | Verifies `PUBLIC_SETUP_KEY` readiness without exposing secrets |
| Sealed Addon Manifest | `https://uni-metadata-sync.newkid.workers.dev/u2.<sealed>/manifest.json` | Generated encrypted installation link for Stremio & Nuvio |

> Self-host deploy instructions live under [Deploying to Cloudflare Workers Free](#deploying-to-cloudflare-workers-free).

---

## Why UnifiedMeta

Installing AIOMetadata and AniSync side-by-side often produces duplicate discovery rows, Cinemeta/IMDb vs. Kitsu ID collisions, flattened anime seasons, lost filler tags, and cellular cold-start stalls:

- **Cross-route anime consistency, OVA-hijack recovery, filler parity & stub pruning:** Keeps Kitsu anime owned by AniSync—preserving continuous episode numbering (`Bleach 366`, `Detective Conan`, `One Piece 1,181`, `I'm Dating a Dark Summoner 11`, `Black Clover Season 2 12`), weekly schedules, seasonal showcases, and distinct arc/cour/movie identities—while **reconciling `[Filler]`, `[Mixed]`, and `[Recap]` badges bidirectionally across verified IMDb (`tt*`) and Kitsu (`kitsu:*`) routes** (persisted via L2 `ann:v1` Edge Cache without modifying playback video IDs), **recovering non-Kitsu anime `series` payloads (`tt7441658`, `tvdb:331753`, `tmdb:73223`) when upstream AIOMetadata collides on a 1-episode Kitsu OVA special** (`Black Clover: Jump Festa 2016 Special` -> verified Season 1 `170` eps `kitsu:13209` + TMDB-air-date-verified Season 2 `12` eps `kitsu:50024`), and trimming synthetic trailing placeholder entries (`1,410 -> 1,181` on One Piece, `1,585 -> 1,224..1,226` on Detective Conan, `26 -> 12` on Black Clover Season 2).
- **Zero missing catalogs, fast mobile posters & clean search ranking:** Raised response caps (`2 MB` catalogs / `4 MB` meta), normalizes oversized non-SVG `image.tmdb.org` `/original` & `/w780` card posters/thumbs/logos to `w500` (`w1280` backdrops), supports **`tvdbc:`** collections and **`calendar-videos`** (`metasDetailed`), deduplicates same-type AIOMetadata rows, always orders **AIOMetadata first -> AniSync second -> opt-in watchlists third**, segregates AniSync search into **Anime Series** and **Anime Movies** (one coalesced upstream fetch), prevents undated search stubs (`Waktu Maghrib`) from outranking dated features, and promotes exact page-1 matches to #1.
- **Mobile-resilient Backup hedging, cooldowns & expired LKG survival:** Aligns foreground limits (`4.2–4.5s` search / `5s` title meta / `8s` discovery) cleanly inside Nuvio's `5–6s` client cutoffs so cellular RTT (`~270–966 ms` on 5G) never causes premature client aborts. Starts **single non-aborting Backup catalog hedging** after `2.5–3.2s` on slow Primary responses while keeping Primary authority, prevents transient enrichment timeouts/503s from poisoning `negativeTTL`, finishes slow cold fetches via **`waitUntil` (`15–18s`)**, and serves **expired Last-Known-Good (LKG) responses (`24h` cap, `HTTP 200`)** if upstreams later go down—while keeping unverified `series` episode metadata locked to Primary/LKG.
- **L1 RAM + L2 Cloudflare PoP Edge Cache (`caches.default`) & smart SWR freshness:** Shares validated non-watchlist responses (up to `4 MB` meta in L2 Edge Cache even when exceeding the `2.2 MB` L1 entry cap) and verified `ann:v1` annotations across cold isolates in each Cloudflare edge PoP under SHA-256 tenant-scoped internal keys (`~16–40 ms` warm hits, zero tokens or watchlists cached), rejects sparse refreshes overwriting rich L2 snapshots, never caches empty misses (`private, no-store`), and exempts completed non-dynamic titles and static catalogs from UTC midnight resets while keeping midnight/release invalidation on live and ongoing shows.
- **Stateless `u2.` encryption & strict SSRF/privacy guards:** Validates upstream manifests against SSRF, private IPv4/IPv6 ranges, custom ports, open redirects (`redirect: "manual"`), and loopback recursion. Strips embedded playback `streams` fields and credential-bearing artwork URLs, sets `Invalid link` / `Same as Primary` feedback cleanly in the setup UI, and seals your links and preferences inside the URL using **HKDF-SHA-256 + AES-256-GCM** with zero database, strict CSP, and disabled telemetry.

## How It Works

<p align="center">
  <img src="assets/diagrams/architecture-overview.svg" alt="UnifiedMeta Architecture &amp; Provider Ownership" width="900" />
</p>

<details>
<summary><strong>Deep Dive: Mobile Resilience &amp; Hedging, Cross-Route Anime Parity, and Stateless u2. Security Diagrams</strong></summary>

<br />

<p align="center">
  <img src="assets/diagrams/mobile-resilience-timeline.svg" alt="UnifiedMeta Mobile Resilience, Hedging &amp; Cache Tiers" width="900" />
</p>

<p align="center">
  <img src="assets/diagrams/anime-cross-route-parity.svg" alt="UnifiedMeta Cross-Route Identity Lock &amp; Episode Parity" width="900" />
</p>

<p align="center">
  <img src="assets/diagrams/security-stateless-setup.svg" alt="UnifiedMeta Stateless Encrypted Setup &amp; Security Guards" width="900" />
</p>

</details>

### Explicitly Out of Scope

UnifiedMeta never implements or stores watch progress/history, continue watching, tracker OAuth/write-back, playback or stream aggregation, custom image generation/compositing, or an independent bulk metadata database. Existing clients and your installed stream/tracker addons retain those responsibilities.

---

## Brand & Visual Identity

- Vector brand masters, dark-surface cuts, black/white/mono variants, and the brand board live in [`assets/brand/`](assets/brand/).
- Served web assets—header emblem, dark-tile `favicon.svg`/`favicon.ico`, PWA icons (`icon-192.png`, `icon-512.png`, `maskable-512.png`, `apple-touch-icon.png`), `site.webmanifest`, OpenGraph/Twitter social card (`og-image.png`), and the Stremio/Nuvio addon backdrop (`addon-background.png`)—live in [`public/`](public/) and are published on every generated addon `manifest.json`.

---

## Local Development

Prerequisites: Node.js `22.23+` or `24.22+`.

```powershell
npm ci
copy .dev.vars.example .dev.vars   # add PUBLIC_SETUP_KEY and optional live-test manifest URLs
npm run typecheck
npm run lint
npm test
npm run build
npm run dev                        # serves Tailwind v4 setup UI & Worker on http://127.0.0.1:8787/
```

With local manifest bindings in ignored `.dev.vars` and `npm run dev` running in terminal 1, run the live parity and setup smoke test suite in terminal 2:

```powershell
npm run test:live
```

See [Local Testing Guide](docs/LOCAL-TESTING.md), [`.dev.vars.example`](.dev.vars.example), and [Environment Bindings](#environment-bindings) for all environment variables and isolated client testing instructions.

---

## Deploying to Cloudflare Workers Free

UnifiedMeta runs on one Cloudflare Workers Free deployment using Static Assets, Web Crypto, and built-in rate-limiting bindings (no KV, D1, R2, Paid plan, or external compute required).

1. Authenticate Cloudflare CLI (`npx cf auth login`) or provide your Cloudflare account API token.
2. Generate a 64-character hex encryption key (`PUBLIC_SETUP_KEY`):
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. Verify the production build and Worker bindings locally:
   ```powershell
   npm run typecheck
   npm run lint
   npm test
   npm run build
   npx cf deploy --dry-run
   ```
4. Deploy via Git Integration (`npx cf build` + `npx cf deploy --prebuilt`) or CLI, then upload `PUBLIC_SETUP_KEY` in Cloudflare Dashboard (**Settings -> Variables and Secrets**, Type: **Secret**) or via CLI:
   ```powershell
   npx cf deploy
   npx cf workers secrets update PUBLIC_SETUP_KEY --worker unifiedmeta --type secret_text
   ```
   *(If setting the secret before initial deploy, pass `--secrets-file .prod.vars`. `cf deploy` sets `keepSecrets: true` so existing Dashboard secrets persist across subsequent Git deployments.)*
5. Confirm `GET https://<your-worker>.workers.dev/api/health` returns `{"ok":true,"setupReady":true,...}` and record your hosted URL.

### Environment Bindings

| Binding | Scope | Type | Description |
|---|---|---|---|
| `PUBLIC_SETUP_KEY` | Production / Dev | Secret (required for setup UI) | 64-character hex key used with HKDF-SHA-256 + AES-256-GCM to seal `u2.` tokens. Set in Cloudflare Dashboard **Variables & Secrets** (`keepSecrets: true`). |
| `PUBLIC_AIO_ORIGINS` | Production / Dev | Text (optional) | Comma-separated HTTPS origin allowlist for AIOMetadata; leave empty or `*` for open public BYO setup. |
| `PUBLIC_ANI_ORIGINS` | Production / Dev | Text (optional) | Comma-separated HTTPS origin allowlist for AniSync; leave empty or `*` for open public BYO setup. |
| `PUBLIC_SETUP_LIMIT` | Production / Dev | Rate Limit | `12` requests / `60s` per client IP protecting `/api/inspect` and `/api/setup`. |
| `PUBLIC_INSTALL_LIMIT` | Production / Dev | Rate Limit | `240` requests / `60s` per tenant protecting `/u2.*` / `/u1.*` install traffic. |
| `TMDB_API_KEY` | Production / Dev | Secret (optional) | Enables verified TMDB detail/credit/trailer fallback enrichment and `kitsu:*` TMDB cross-ID resolution for Nuvio Mobile, TV, Desktop, and Web. |
| `MDBLIST_API_KEY` | Production / Dev | Secret (optional) | Enables verified `imdb_id`/`tvdbId`/`malId` bridge lookup for Kitsu anime titles (with start-year / Episode-1 split-cour collision guard) so MDBList ratings and TMDB client modules fire on official Nuvio clients. |
| `INSTALL_TOKEN` | Local Dev only | Secret (optional) | Revocable random URL-safe token (`43–128` chars) for single-tenant local checks. |
| `AIOMETADATA_MANIFEST_URL` | Local Dev only | Secret (optional) | Primary configured AIOMetadata manifest URL for single-tenant `npm run test:live`. |
| `AIOMETADATA_BACKUP_MANIFEST_URL` | Local Dev only | Secret (optional) | Different Backup AIOMetadata manifest URL for failover testing. |
| `ANISYNC_MANIFEST_URL` | Local Dev only | Secret (optional) | Configured AniSync manifest URL for single-tenant `npm run test:live`. |
| `AIOMETADATA_ORIGIN` | Local Dev only | Secret (optional) | Exact HTTPS origin for `AIOMETADATA_MANIFEST_URL`. |
| `AIOMETADATA_BACKUP_ORIGIN` | Local Dev only | Secret (optional) | Exact HTTPS origin for `AIOMETADATA_BACKUP_MANIFEST_URL` when hosted on a different domain. |
| `ANISYNC_ORIGIN` | Local Dev only | Secret (optional) | Exact HTTPS origin for `ANISYNC_MANIFEST_URL`. |
| `ANISYNC_WATCHLIST_CATALOGS` | Local Dev only | Text (optional) | Comma-separated opt-in AniSync watchlist catalog IDs for single-tenant mode. |

---

## Governance, Legal & Project Docs

### Policies & Licensing

- [GNU AGPL-3.0 License](LICENSE) (`AGPL-3.0-or-later`)
- [Privacy Policy](PRIVACY.md) — zero database, encrypted `u2.` tokens, artwork redaction, and upstream boundaries
- [Terms of Use & Disclaimer](TERMS.md) — BYO manifest obligations, metadata-only scope, and AGPL-3.0 disclaimers
- [Security Policy](SECURITY.md) — cryptographic design, SSRF/CSP protections, and vulnerability disclosure
- [Contributing Guidelines](CONTRIBUTING.md) — scope boundaries, hygiene checks, and Conventional Commits
- [Code of Conduct](CODE_OF_CONDUCT.md) — Contributor Covenant v2.1
- [Credits & Upstream Attribution](CREDITS.md) — full acknowledgments to AIOMetadata, AniSync, Stremio, Nuvio, and data sources

### Engineering & Architecture Documentation

- [Architecture & Contracts](docs/ARCHITECTURE.md)
- [Implementation Plan (Phases 0–6)](docs/IMPLEMENTATION-PLAN.md)
- [Phase 0 Research](docs/RESEARCH.md)
- [Compatibility Report](docs/COMPATIBILITY-REPORT.md)
- [Local Testing Guide](docs/LOCAL-TESTING.md)
- [Environment Bindings](#environment-bindings)
- [Current Handoff](docs/HANDOFF.md)

---

## Credits & Maintainer

UnifiedMeta routes strictly through independent upstream community addons without claiming ownership of upstream catalogs or artwork. Full upstream credits are documented in [CREDITS.md](CREDITS.md), including **AIOMetadata** ([`cedya77/aiometadata`](https://github.com/cedya77/aiometadata), [`FromDerik/AIOMetadata`](https://github.com/FromDerik/AIOMetadata), ElfHosted), **AniSync** ([`atharvkharbade/anisync-addon`](https://github.com/atharvkharbade/anisync-addon)), **Stremio** ([`stremio-addon-sdk`](https://github.com/Stremio/stremio-addon-sdk), [`stremio-core`](https://github.com/Stremio/stremio-core)), **Nuvio** ([`NuvioMobile`](https://github.com/NuvioMedia/NuvioMobile), [`NuvioTV`](https://github.com/NuvioMedia/NuvioTV)), and ID mapping references (`Fribb/anime-lists`, `Anime-Lists/anime-lists`, `manami-project/anime-offline-database`, `AniZip`).

Created and maintained by **Biraj Sarkar** ([iambiraj.vercel.app](https://iambiraj.vercel.app) &middot; [GitHub `@Biraj2004`](https://github.com/Biraj2004) &middot; [X `@birajdev2004`](https://x.com/birajdev2004)).
