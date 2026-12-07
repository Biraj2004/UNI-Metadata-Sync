# Local testing

Use Node.js 22.23+ or 24.22+. Run all commands from the primary `UNI-Metadata-Sync` repository.

```powershell
npm ci
copy .dev.vars.example .dev.vars   # fill in PUBLIC_SETUP_KEY (and optional live-test bindings)
npm run typecheck
npm run lint
npm test
npm run build
npx cf deploy --dry-run
npm run dev
```

The Worker and Tailwind v4 setup website listen on [127.0.0.1:8787](http://127.0.0.1:8787/).

- Public setup page: open `http://127.0.0.1:8787/` in a browser and bring three already-configured links (`Primary AIOMetadata`, a different `Backup AIOMetadata`, and `AniSync`), verifying `/brand-mark.svg`, `/favicon.svg`, `/site.webmanifest`, `#credits`, and footer policy links render without CSP/console errors.
- Keep `.dev.vars`, private manifest URLs, and generated `/u2..../manifest.json` URLs out of logs, screenshots, commits, and shared browser sessions.
- Run `npm run test:live` in a second terminal while `npm run dev` is running to verify `/api/health` (`0.5.0`), single-tenant parity across 22 title fixtures and 12 live catalogs (including segregated `Search - Anime Series` & `Search - Anime Movies`), live Backup AIOMetadata, and `/api/setup` (`u2.` round-trip).
- Production instance check: `GET https://uni-metadata-sync.newkid.workers.dev/api/health` returns `{"ok":true,"setupReady":true,"version":"0.5.0"}` (`Cache-Control: private, no-store`); see [Environment Bindings](../README.md#environment-bindings) for self-hosted deployments.

## Nuvio Web Enhanced & Stremio checks

1. For `NuvioWebEnhanced` on [localhost:3000](http://localhost:3000/), use an isolated guest browser profile (**Continue without account**), open **Settings → Addons**, and install the generated UnifiedMeta manifest URL.
2. Check movies (`Inception` via `tt1375666` and `tmdb:27205`), regular TV (`Breaking Bad`, `Money Heist`), native anime (`Bleach` `kitsu:244` with filler labels, `One Piece` `kitsu:12`, `TYBW` cours, `Mugen Train` movie vs. TV recut), and custom discovery/watchlist rows.
3. For Stremio Desktop or Web (`stremio://` button works on HTTPS deployments), test in an isolated profile or disable existing addons temporarily rather than deleting them so rollback takes one click.
