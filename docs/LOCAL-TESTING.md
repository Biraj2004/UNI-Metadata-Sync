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
- Run `npm run test:live` in a second terminal while `npm run dev` is running to verify `/api/health` (`0.5.5`), single-tenant parity across `37` title checks, `9` cross-route anime `[Filler]`/`[Mixed]`/`[Recap]` parity pairs, `12` live catalogs/searches/schedules (including segregated `Search - Anime Series` & `Search - Anime Movies`), live Backup AIOMetadata, and `/api/setup` (`u2.` round-trip).
- Production instance check: `GET https://uni-metadata-sync.newkid.workers.dev/api/health` returns `{"ok":true,"setupReady":true,"version":"0.5.5"}` (`Cache-Control: private, no-store`); see [Environment Bindings](../README.md#environment-bindings) for self-hosted deployments.

<p align="center">
  <img src="../assets/diagrams/mobile-resilience-timeline.svg" alt="UnifiedMeta Mobile Resilience, Hedging &amp; Cache Tiers" width="900" />
</p>

## Nuvio Web Enhanced & Stremio checks

1. For `NuvioWebEnhanced` (e.g. `node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 3104` or `localhost:3000`), use an isolated guest browser profile (**Launch as Guest** / `localStorage.nuvio_anon = "1"`), open **Settings → Addons** (`/settings?localTesting=true`), and install the generated UnifiedMeta manifest URL.
2. Verify `/dashboard?localTesting=true` renders catalogs strictly top-to-bottom and cards strictly left-to-right, and test movies (`The Prestige`, `Inception` via `tt1375666` & `tmdb:27205`, `Waktu Maghrib` `tt25872924`), regular TV (`The Sopranos`, `Bloodhounds`, `Breaking Bad`, `Money Heist`), native anime across both Series & Anime search (`Bleach` `tt0434665`/`kitsu:244` with `204` filler/mixed tags, `Death Note` `tt0877057`/`kitsu:1376`, `One Piece` `tt0388629`/`kitsu:12`, `Tomodachi Game` `tt15830678`/`kitsu:45401`, `TYBW` cours, `Mugen Train` movie vs. TV recut), and custom discovery/watchlist rows.
3. For Stremio Desktop or Web (`stremio://` button works on HTTPS deployments), test in an isolated profile or disable existing addons temporarily rather than deleting them so rollback takes one click.

### Cellular stability checks

- Confirm Android's active default network is `CELLULAR` with `adb shell dumpsys connectivity`. Use the phone's physical browser for carrier ingress. ADB reverse exercises localhost functionality only. The testing computer's default route is independent of the phone's.
- `GATEWAY_TIMING=1` enables `Server-Timing` for authenticated operator-token metadata and catalog requests. The header shows route category, observed duration and cache state. Leave it off by default. It contains neither request values nor CPU measurements. Keep Worker invocation logging disabled.
- Use an isolated browser tab for slow-link controls. Record catalog JSON status separately from image download completion, decode and visible rendering. Restore tab throttling after each run. Test the isolated candidate on cellular before promoting it. Keep existing client installations intact.

## Metadata regression replay

1. Start UnifiedMeta with `npm run dev`. Start the Nuvio Web reference checkout or an isolated copy with `node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 3104` from that client directory. In a separate browser profile, select **Launch as Guest**, open `/settings?localTesting=true`, select **Addons**, and install the local manifest. Keep the bearer URL out of screenshots and shared exports.
2. Search for Tomodachi Game and Prison Break. Open the Tomodachi title and confirm 12 episodes. Repeat with Chrome DevTools Slow 4G, 3G, offline, and then online. On the Network panel, record whether manifest, catalog, metadata, or artwork requests failed and when. Browser cache controls and a Worker restart test different layers, so record both cache states. [Chrome DevTools network reference](https://developer.chrome.com/docs/devtools/network/reference?hl=en)
3. For stock Stremio Web sign into an isolated test profile and use an approved HTTPS install URL. Open **Addons**, install the manifest, then go to **Discover** and select the addon's catalogs. Search for Tomodachi Game and Prison Break and open movie and series details. Confirm that a LumiereDB catalog with a required genre sends the selected option and forwards `skip` on its next page. Record the client version and exact metadata IDs so overlapping addon results can be attributed to the right source. [Stremio SDK addon testing](https://stremio.github.io/stremio-addon-sdk/testing.html)
4. When Airtel, Jio and Vi SIM access is available, repeat on the same phone and addon profile with Wi-Fi disabled, then repeat with Wi-Fi enabled. Distinguish the carrier path from any independent artwork host error. Record successful requests and failures with the same fields used for browser throttling.
