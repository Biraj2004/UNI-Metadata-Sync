# Implementation plan

## Phase 0 — evidence and feasibility

The [research report](RESEARCH.md) records pinned source and licenses, tests of public endpoints, representative scope collisions, client behavior in source, and current Cloudflare limits. Both live addon roots expose setup capabilities only. Configured upstream access, safe badge URLs and installed-client behavior remain gates below.

## Phase 1 — minimal unified gateway

The private Worker and the local automated checks are implemented. See the [local testing guide](LOCAL-TESTING.md) and [compatibility report](COMPATIBILITY-REPORT.md) for the current integration evidence. The gateway retains validated routing capabilities for 60 seconds in per-Worker memory. Configured catalog and metadata payloads use private/no-store and do not enter Workers Cache. Catalog IDs include both provider and type to keep duplicate original IDs stable across types.

1. Build one strict TypeScript Worker with native fetch, a pinned `cf` toolchain and ignored local secrets. Implement authenticated manifest, catalog and meta GETs with protocol CORS. Use exact HTTPS origin and path allowlists for each provider and reject redirects initially. Keep authorized configured responses private/no-store. Skip shared cache writes while their public eligibility is unresolved.
2. Validate configured manifests from the two saved profile URLs. Use a reviewed catalog allowlist, preserving upstream catalog types, ordering, extras, pagination and poster shape. Namespace only catalog IDs, and use exact reversible routing. Accept `movie` and `series` cards in an AniSync `anime` row. Enable existing personalized catalogs only with explicit configuration, and omit any art or links exposing profile credentials. Preserve individually verified safe decorated URLs.
3. Use one upstream per catalog/meta operation. Keep current provider preferences only for verified type/ID pairs. Use AniSync's Kitsu routes and AIOMetadata's supported IMDb and regular title routes. Preserve native title/video IDs and list order, validate the response, and treat absent, inconsistent or timed-out results as unavailable. Defer alias expansion, cross-provider fallback, merged search, artwork substitution and episode repair. Exclude extra resources and embedded playback fields.
4. Run typecheck, lint, unit/integration tests and local `cf build`. Exercise source-derived configured mocks and public-root excerpts, then use configured captures when secrets are available. Assert exact escaped extras, distinct catalog IDs, mixed types, pagination and native movie and series video IDs. Test a legitimate empty page, an ambiguous empty meta response, a missing upstream profile, HTTP 429, a timeout and malformed or oversized JSON separately. Verify private/no-store, redaction and blocked redirects. See [Phase 1 acceptance gates](RESEARCH.md#smallest-phase-1-and-acceptance-gates).

Exit for local Phase 1 is a buildable gateway with those fixture tests passing. Live readiness requires both configured manifests on permitted hosts and bounded sample requests. ElfHosted's public root is evidence only until the host confirms gateway use is permitted. Any staging or deployed Worker measurement requires separate approval. Final compatibility requires the installed-client checks in Phase 4.

## Phase 2 — validation and verified mapping corrections
Reproduce confirmed defects; add minimal identity checks and reuse mapping datasets/compatible utilities. Add scope-aware title/episode correction and overrides only for proven failures. Introduce indexed D1 only if necessary, with versioned imports. Preserve native IDs on ambiguity; test collisions and exact episode identities.
Exit: documented correction provenance, no silent misidentification, regression tests for original failures.

## Phase 3 — search, catalog and artwork refinement
Implement configurable catalog visibility/order/labels, compatible search dedup/ranking, verified art fallback and consistent posters, preserve filler tags. Native anime grouping by default; verified grouping only where justified and supported by both clients. Forward existing release calendars, seasonal catalogs and badge URLs. No new progress or overlay features.
Exit: search/canonical scope/pagination and artwork fixtures pass, long-list CPU tested.

## Phase 4 — client compatibility and performance
Test Stremio Web and available mobile/TV clients, Nuvio Mobile/TV where available. Compare baseline and native/IMDb routes, actual requested video IDs and client rendering. Isolate client enrichment vs upstream defect. Measure Worker CPU, latency, memory/payload, cache behavior and free quota failure. Record manual checks not performed. Do not claim unsupported client compatibility.
Exit: required tests in ACCEPTANCE-TESTS.md pass for intended clients, or blockers explicitly documented.

## Phase 5 — configuration and release
Minimal static configuration UI if necessary, accessible catalog controls, safe diagnostics, secret-free export, setup/rollback guide. Run lint/typecheck/test/build; deploy to Free only with approval. Switch one client at a time, retain old working addon configuration for rollback. No paid fallback.

## Out of scope across all phases
Watch progress/history/continue watching, tracker OAuth/sync/write-back, playback, stream aggregation, custom poster rendering, full independent replacement of upstreams, broad public multi-tenant service, paid infrastructure, comprehensive metadata database.
