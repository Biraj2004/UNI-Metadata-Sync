# UnifiedMeta handoff

Updated 7 December 2026.

## Current milestone

- **All local phases (Phases 0–5) are implemented and verified.** [Implementation plan](IMPLEMENTATION-PLAN.md) · [Architecture](ARCHITECTURE.md)
- Public setup website (`index.html`, `src/setup-page.ts`, `src/setup-page.css` using Tailwind CSS v4 `@tailwindcss/vite`) lets general-public users verify three already-configured manifest URLs (Primary AIOMetadata, a different Backup AIOMetadata, and AniSync), inspect/toggle/reorder/rename catalogs and watchlists (`POST /api/inspect`), and mint one stateless **HKDF-SHA-256 + AES-256-GCM** encrypted `u2.` install URL (`POST /api/setup`) with a prominent pre-configuration disclaimer.
- Brand system, static web/PWA/OG assets, addon `logo`/`background` manifest metadata, upstream credits section & [`CREDITS.md`](../CREDITS.md), and tasteful maintainer attribution (`Biraj Sarkar` / `Biraj2004`) added across `assets/brand/`, `public/`, `index.html`, `src/index.ts`, `README.md`, and `package.json`.
- Gateway (`src/index.ts`, `src/protocol.ts`, `src/install.ts`) resolves dynamic AIOMetadata catalogs + compressed config URLs, opt-in AniSync watchlists, `tmdb:`/`tvdb:` cross-ID matching, `app_extras`/`links`/`trailers`/`landscapePoster` projection, safe decorated-poster `url=`/`fallback=` extraction, page-1 exact-title search ranking, Backup movie + movie-catalog failover with strict series episode isolation, `OPTIONS`/`HEAD` CORS, `/api/health`, and open SSRF-safe public BYO mode.
- Local verification passed: `npm run typecheck`, `npm run lint`, `npm test` (26/26), `npm run build`, `npx cf deploy --dry-run`, `npm run test:live` (19 live meta fixtures + 6 live catalogs + `/api/inspect` + `/api/setup`), and Chromium responsive checks at `1440x900`, `768x1024`, and `375x812`. [Compatibility report](COMPATIBILITY-REPORT.md)

## Git and deployment readiness

- Consolidated onto `main` only (no feature branches remaining).
- CI workflow added at `.github/workflows/ci.yml`; template `.dev.vars.example` and Cloudflare Free deployment steps documented in [README.md](../README.md) and [config/README.md](../config/README.md).
- **Next user step:** Authenticate with Cloudflare (`npx cf auth login`), deploy via `npx cf deploy`, and set the production `PUBLIC_SETUP_KEY` secret (`npx cf workers secrets update PUBLIC_SETUP_KEY --worker unifiedmeta`), then verify `https://<your-worker>.workers.dev` with Stremio Desktop/Web and Nuvio clients.
