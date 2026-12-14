# Local testing

[Install and deployment](../README.md) · [Architecture](ARCHITECTURE.md) · [Compatibility results](COMPATIBILITY-REPORT.md) · [Release checks](IMPLEMENTATION-PLAN.md#release-checks)

## Start and verify the Worker

Use Node.js 24.22 or later in the Node 24 line to match CI. Run the commands below from the project root.

```powershell
npm ci
Copy-Item .dev.vars.example .dev.vars
npm run typecheck
npm run lint
npm test
npm run build
npx cf deploy --dry-run
npm run dev
```

Open [localhost:8787](http://127.0.0.1:8787/). Start with the bindings in [`.dev.vars.example`](../.dev.vars.example). A setup key enables the website. Add the private development token and configured provider URLs and origins for the live suite. Include the Backup bindings to exercise the public three-link setup and Backup checks. Keep secrets and install URLs out of issues, logs, screenshots, and commits.

### Run configured-provider tests

With the Worker running, open a separate terminal and run:

```powershell
npm run test:live
```

The [live check](../tests/live-check.mjs) compares direct providers with gateway responses. It covers movies, multi-season TV, split cours, specials, cross-route episode annotations, search and pagination, Backup, and setup. Report an upstream timeout or missing optional enrichment separately from a verified gateway defect. When measuring first responses, use isolated Worker state or disable local cache persistence in a temporary dev configuration. Restarting the Worker can retain on-disk snapshots.

Check `/api/health` on the target. An `ok` and `setupReady` response confirms setup readiness. Install and exercise a test manifest to establish provider and client compatibility.

## Check clients

1. Start the reference Nuvio Web checkout using its own development instructions. Use an isolated or guest browser profile and open **Settings → Addons** to install the test manifest. Keep the working profiles intact.
2. Verify catalog order, use search, and open selected movie, TV, and anime cards. Include Tomodachi Game and both One Piece routes. Compare the exact selected provider, title IDs, episode IDs, and thumbnails. Check a split cour or special separately where a correction touches anime scope.
3. For stock Stremio, use an isolated profile and an HTTPS test install URL where required by the client. Open **Addons**, install the manifest, then verify **Discover**, search, and details. Check a required catalog genre and a second page. [Stremio addon testing](https://stremio.github.io/stremio-addon-sdk/testing.html)
4. When overlapping addons are installed, verify which provider supplied the detail response. Catalog origin alone does not identify the detail source in Nuvio Android. [Observed Android example](COMPATIBILITY-REPORT.md#tomodachi-game-android-provider-selection--14-december-2026)

## Repeat the phone benchmark

1. Verify the target revision. On Android, use `adb shell dumpsys connectivity` to confirm the active default transport. Use the same physical phone, browser, configured addon, and routes for unthrottled cellular and Wi-Fi. ADB reverse is a localhost check. Carrier requests must originate on the phone.
2. Use a temporary phone browser tab and disable its HTTP cache. Record requests sequentially and give each route the same sample count and deadline. Leave provider and edge caches in their normal states unless you explicitly want to measure cache misses. List the first observed request separately from the median.
3. For a repeatable slow run, configure 700 ms latency, 256 kbit/s download, and 96 kbit/s upload using browser throttling. The profile emulates bandwidth and latency. Verify physical carriers, disconnects, and packet loss in separate runs. Restore the phone and browser network settings after testing. [Chrome DevTools network reference](https://developer.chrome.com/docs/devtools/network/reference)
4. Record HTTP status, full-body time, and optional time before headers. Verify title identity, ordered episode IDs, and response field availability. Measure poster load time separately from catalog JSON. If using the real client, record whether the poster visibly appeared within the observation window.
5. Publish the median, sample count, network profile, revision, and failure counts. Use the [14 December benchmark](COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026) as the comparison reference.

`GATEWAY_TIMING=1` adds a `Server-Timing` header for authenticated operator-token metadata and catalog requests. It reports route category, elapsed duration, and cache state. Leave it off by default. Compare Worker CPU separately in Cloudflare metrics.

### Compare custom posters

Create one private install with the optional poster field blank and another with your configured template. Use the same titles and the same viewport. Verify the provider poster is unchanged with the field blank, then compare the direct custom image, first signed Worker fetch, and a signed fetch with a warm Worker cache. Use a fresh browser profile for each pass so an already decoded image cannot be counted as a network response.

On the slow profile, count image timeouts separately from successful medians. For a failed custom request, inspect the fallback redirect and check that the original provider image loads. Keep template URLs, keys, and signed URLs out of published results. [Example comparison](COMPATIBILITY-REPORT.md#follow-up-browser-comparison)
