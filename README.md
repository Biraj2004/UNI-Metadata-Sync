<p>
  <img src="assets/brand/unifiedmeta-symbol.svg" width="56" height="56" alt="UnifiedMeta mark" />
</p>

# UnifiedMeta

Stateless, Cloudflare Free-ready metadata gateway and public setup website for Stremio and Nuvio—created and maintained by **[Biraj Sarkar](https://iambiraj.vercel.app)** ([`@Biraj2004`](https://github.com/Biraj2004)). Combines three pre-configured manifests—**Primary AIOMetadata**, a **different Backup AIOMetadata**, and **AniSync**—into one encrypted installation URL.

> **Important:** UnifiedMeta **does not configure** AIOMetadata or AniSync manifests for you. Configure your upstream providers, catalogs, API keys, and trackers on each addon's own website first, then paste the installation links they generate into UnifiedMeta.

## Why UnifiedMeta instead of separate addons?

Installing AIOMetadata and AniSync side-by-side creates catalog duplication, ID collisions, flattened anime seasons, lost filler labels, and unguarded fallback behavior:

- **Preserves native anime structure:** Keeps Kitsu anime owned by AniSync—continuous numbering (e.g. Bleach 366 episodes, One Piece 1,410 episodes), inline filler/mixed labels, seasonal showcases, weekly calendars, and distinct sequel/arc/movie entries (TYBW cours, Demon Slayer arcs, Mugen Train film vs. TV recut).
- **Backup movie failover without series drift:** When Primary AIOMetadata is unavailable or rate-limited, Backup AIOMetadata automatically recovers exact IMDb/TMDb movies and matching movie discovery/search catalogs—while locking series metadata to Primary so differing episode rosters never mix silently.
- **Full catalog discovery & customization:** Dynamically preserves your configured MDBList, streaming service, schedule, and opt-in AniSync watchlist catalogs, avoids duplicating AIOMetadata's anime rows by default, and supports custom visibility, ordering, display labels, and page-1 exact-title search ranking.
- **Privacy & stateless encryption:** Validates manifests against SSRF, private IPs, and open redirects, strips embedded playback fields and profile-bearing artwork URLs (extracting safe fallback artwork when available), and seals your links and preferences inside the URL using **HKDF-SHA-256 + AES-256-GCM** with zero database and `private, no-store` responses.

## What it does not do

No watch progress/history, tracker OAuth/write-back, media playback, stream aggregation, custom image rendering, or standalone metadata database. Stremio, Nuvio, and your stream/tracker addons keep those responsibilities.

## Local development

Prerequisites: Node.js 22.23+ or 24.22+.

```powershell
npm ci
cp .dev.vars.example .dev.vars   # fill in PUBLIC_SETUP_KEY (and optional live-test bindings)
npm run typecheck
npm run lint
npm test
npm run build
npm run dev                      # serves setup UI & Worker on http://127.0.0.1:8787/
```

With configured local bindings in `.dev.vars` and `npm run dev` running, verify live upstream parity and the 3-link public setup API in a second terminal:

```powershell
npm run test:live
```

## Deploying to Cloudflare Workers Free

UnifiedMeta runs on one Cloudflare Workers Free deployment using Static Assets, Web Crypto, and built-in rate-limiting bindings (no KV, D1, R2, Paid plan, or external servers required).

1. Authenticate with Cloudflare CLI (`npx cf auth login`) or use your Cloudflare account token.
2. Generate a 64-character hex encryption key (`PUBLIC_SETUP_KEY`):
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. Verify the build and Worker bindings locally:
   ```bash
   npm run build
   npx cf deploy --dry-run
   ```
4. Deploy and upload `PUBLIC_SETUP_KEY`:
   ```bash
   npx cf deploy
   npx cf workers secrets update PUBLIC_SETUP_KEY --worker unifiedmeta
   ```
   *(Or deploy with a dedicated production secrets JSON/env file containing `PUBLIC_SETUP_KEY` via `npx cf deploy --secrets-file .prod.vars`.)*

## Brand Assets

- Primary vector symbol, small-size favicon cut, black/white/mono marks, and brand showcase live in [`assets/brand/`](assets/brand/) (see [`brand-kit-board.png`](assets/brand/brand-kit-board.png)).
- Web PWA icons, dark-tile `favicon.svg`/`favicon.ico`, OpenGraph/Twitter social images (`og-image.png`, `twitter-image.png`), and the Stremio/Nuvio addon banner (`addon-background.png`) are served from [`public/`](public/) and exposed directly in the generated addon `manifest.json`.

## Credits & Upstream Attribution

UnifiedMeta depends on and honors the independent open-source addons, protocols, and research projects listed in full in [CREDITS.md](CREDITS.md):

- **AIOMetadata** — [cedya77/aiometadata](https://github.com/cedya77/aiometadata) (v4.2.3 upstream), [FromDerik/AIOMetadata](https://github.com/FromDerik/AIOMetadata), and [ElfHosted docs](https://docs.elfhosted.com/app/aiometadata/)
- **AniSync** — [atharvkharbade/anisync-addon](https://github.com/atharvkharbade/anisync-addon)
- **Protocol & Clients** — [Stremio Addon SDK](https://github.com/Stremio/stremio-addon-sdk), [stremio-core](https://github.com/Stremio/stremio-core), [NuvioMobile](https://github.com/NuvioMedia/NuvioMobile), and [NuvioTV](https://github.com/NuvioMedia/NuvioTV)
- **ID Mapping References & Stack** — [Fribb/anime-lists](https://github.com/Fribb/anime-lists), [Anime-Lists/anime-lists](https://github.com/Anime-Lists/anime-lists), [anime-offline-database](https://github.com/manami-project/anime-offline-database), [AniZip](https://api.ani.zip), Cloudflare Workers, Tailwind CSS v4, and Vite+

## Maintainer

Built and maintained by **Biraj Sarkar** ([iambiraj.vercel.app](https://iambiraj.vercel.app) · [GitHub `@Biraj2004`](https://github.com/Biraj2004) · [X `@birajdev2004`](https://x.com/birajdev2004)).

## Documents

- [Architecture and contracts](docs/ARCHITECTURE.md)
- [Implementation plan](docs/IMPLEMENTATION-PLAN.md)
- [Phase 0 research](docs/RESEARCH.md)
- [Local testing guide](docs/LOCAL-TESTING.md)
- [Compatibility report](docs/COMPATIBILITY-REPORT.md)
- [Current handoff](docs/HANDOFF.md)
- [Credits and attribution](CREDITS.md)
- [Configuration inputs](config/README.md)
