# UnifiedMeta handoff

Updated 7 December 2026.

## Current milestone

- **All local phases (Phases 0–5) are implemented and verified.** [Implementation plan](IMPLEMENTATION-PLAN.md) · [Architecture](ARCHITECTURE.md)
- Public setup website (`index.html`, `src/setup-page.ts`, `src/setup-page.css` using Tailwind CSS v4 `@tailwindcss/vite`) lets general-public users verify three already-configured manifest URLs (Primary AIOMetadata, a different Backup AIOMetadata, and AniSync), inspect/toggle/reorder/rename catalogs and watchlists (`POST /api/inspect`), and mint one stateless **HKDF-SHA-256 + AES-256-GCM** encrypted `u2.` install URL (`POST /api/setup`) with a prominent pre-configuration disclaimer.
- Brand system, static web/PWA/OG assets, addon `logo`/`background` manifest metadata, upstream credits section & [`CREDITS.md`](../CREDITS.md), and tasteful maintainer attribution (`Biraj Sarkar` / `Biraj2004`) added across `assets/brand/`, `public/`, `index.html`, `src/index.ts`, `README.md`, and `package.json`.
- Added GNU AGPL-3.0 [`LICENSE`](../LICENSE), [`PRIVACY.md`](../PRIVACY.md), [`TERMS.md`](../TERMS.md), [`SECURITY.md`](../SECURITY.md), [`CONTRIBUTING.md`](../CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](../CODE_OF_CONDUCT.md), and [`.github/PULL_REQUEST_TEMPLATE.md`](../.github/PULL_REQUEST_TEMPLATE.md); updated [`README.md`](../README.md) with centered brand header, tags, Hosted Instance section, and updated doc links across [`ARCHITECTURE.md`](ARCHITECTURE.md), [`IMPLEMENTATION-PLAN.md`](IMPLEMENTATION-PLAN.md), [`COMPATIBILITY-REPORT.md`](COMPATIBILITY-REPORT.md), and [`LOCAL-TESTING.md`](LOCAL-TESTING.md).
- Gateway (`src/index.ts`, `src/protocol.ts`, `src/install.ts`) resolves dynamic AIOMetadata catalogs + compressed config URLs, opt-in AniSync watchlists, `tmdb:`/`tvdb:` cross-ID matching, `app_extras`/`links`/`trailers`/`landscapePoster` projection, safe decorated-poster `url=`/`fallback=` extraction, page-1 exact-title search ranking, Backup movie + movie-catalog failover with strict series episode isolation, `OPTIONS`/`HEAD` CORS, `/api/health`, and open SSRF-safe public BYO mode.
- Local verification passed: `npm run typecheck`, `npm run lint`, `npm test` (`28/28`), `npm run build` (`48.93 kB` Worker / `19` assets), `npx cf deploy --dry-run`, `npm run test:live`, live Chrome interactive E2E workflow (engineered optical pill buttons, zero loading width shift, single-row desktop action alignment, watchlists/rename/reorder -> live `manifest.json` + movie/anime meta verification), and Chromium responsive checks at `1440x900`, `768x1024`, and `375x812`. [Compatibility report](COMPATIBILITY-REPORT.md)

## Git and deployment readiness

- Consolidated onto `main` only (no feature branches remaining).
- CI workflow at [`.github/workflows/ci.yml`](../.github/workflows/ci.yml), `.dev.vars.example`, and Cloudflare Free deployment instructions in [`README.md`](../README.md) and [`config/README.md`](../config/README.md).
- **Next user step:** Authenticate with Cloudflare (`npx cf auth login`), deploy via `npx cf deploy`, set `PUBLIC_SETUP_KEY` (`npx cf workers secrets update PUBLIC_SETUP_KEY --worker unifiedmeta`), update the **Hosted Instance** section in [`README.md`](../README.md), and verify with Stremio Desktop/Web and Nuvio clients.
