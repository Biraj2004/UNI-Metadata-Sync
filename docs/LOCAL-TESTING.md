# Local testing

Use Node 24.22 or another release listed in `package.json`. Run the commands in the primary repository.

```powershell
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run dev
```

The Worker listens on [127.0.0.1:8787](http://127.0.0.1:8787/). Supply the five local bindings listed in [configuration inputs](../config/README.md) through the ignored `.dev.vars` file before startup. Use the manifest form `http://127.0.0.1:8787/<INSTALL_TOKEN>/manifest.json`. The path contains the bearer credential. Keep it out of logs, screenshots and shared browser sessions. The unauthenticated root intentionally returns HTTP 404.

Run `npm run test:live` in a second terminal. It uses the configured origins and the local Worker, comparing ordered catalog IDs and types, exact video IDs and numbering, artwork URL equality, thumbnail and filler counts and response sizes. The output contains public title identifiers rather than configured URLs or full private responses. Results can vary when upstream catalogs or artwork change.

## Nuvio Web Enhanced

Run `npm run dev` from the NuvioWebEnhanced checkout, using its existing Next.js dependencies and local configuration. This check reused the existing server at [localhost:3000](http://localhost:3000/) after verifying that it was running this checkout. Use a separate browser profile and choose **Continue without account**. Open [local settings](http://localhost:3000/settings?localTesting=true), choose **Addons**, and install the local manifest through the normal URL field. The guest session stores its addon configuration locally.

Search for Bleach and open the Anime result for Kitsu and the Series addon result for IMDb. Confirm the requests go to the local Worker. Repeat with a regular movie, Breaking Bad, the two TYBW cours and Mugen Train movie/TV entries. Inspect each returned `meta.id` and `videos[].id` separately from season selectors, episode labels and artwork. The client exposes TMDB enrichment preferences through its own configuration, so record the settings used for each comparison.

## Stremio manual check

1. Start the Worker with the configured local bindings and use a disposable addon configuration where possible. In the Stremio desktop client, paste the private manifest URL in the Add-ons search field and install UnifiedMeta. Stremio Web can depend on its origin, browser policy and transport support for local HTTP. Record the platform and any installation refusal.
2. Use UnifiedMeta's Discover and Search catalogs. Check the movie catalog, the TV genre or paginated rows, and a mixed Anime search page. Check the original Bleach title from the Kitsu and IMDb search rows, the TYBW entries, and the Mugen Train film and TV recut.
3. Compare the observed metadata requests, title IDs, ordered video IDs and season/episode numbers with `npm run test:live`. Compare art, filler labels and specials in the UI. Record the metadata provider that supplied the details if Cinemeta competes for the same ID. Test the normal baseline and any separately authorized changes in an isolated profile.
4. Remove the test installation from the isolated profile when finished and retain the existing configured addons. No playback test is required for Phase 1 metadata delivery.
