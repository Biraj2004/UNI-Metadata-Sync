# UnifiedMeta — repository instructions for Codex

## Mission
Build one Stremio-compatible metadata addon for Stremio and Nuvio that reuses existing hosted AIOMetadata and AniSync. Aggregate their catalogs, route metadata requests, validate responses and correct confirmed gaps. Correct identity, seasons, arcs, episodes and artwork take priority over completeness and speed. This file supersedes all earlier planning packs.

## Hard constraints
- Host our application exclusively on Cloudflare Free. No paid plans, VM, VPS, Docker, Redis, paid APIs, external database, mandatory external compute or runtime AI. Existing hosted AIOMetadata and AniSync and free metadata/mapping services are allowed upstream dependencies; this is not fully independent self-hosting. Local development is allowed.
- Do not implement watch progress, watch history, continue watching, playback, stream aggregation, tracker OAuth/sync/write-back, personalized badge generation, image processing or a new comprehensive metadata database. The clients and existing integrations own these responsibilities. Forward existing upstream watchlist catalogs and decorated poster URLs only when configured and safe; do not infer viewing state.
- Reuse upstream responses, existing mapping datasets and compatible licensed utilities. Avoid modifications to upstream repositories. Check licenses, terms, attribution, API access and pinned versions before incorporating anything.
- Preserve native public IDs and video IDs unless verified scope-aware mappings and actual client tests justify a change. Separate title identity, display order, episode identity and playback ID. Do not invent playback IDs or assume that a franchise ID uniquely identifies an arc. No guessed offsets or fuzzy episode matching. Unknown/conflicting mappings remain native or unresolved.
- Preserve upstream catalog types, extras, pagination, sort and poster shape. Namespace gateway catalog IDs only, translating back to original IDs exactly. Advertise only genuinely implemented resources and types; do not expose a stream resource. Stable addon ID and stable installed identifiers.
- Security: private single-user deployment initially. Store configured manifest URLs in Worker secrets and ignored local variables, never commit or log them. Do not accept arbitrary fetch destinations. Allowlist origins and path shapes, validate redirects, use bounded fetches and safe errors. Use a revocable high-entropy installation credential, separate configuration authorization, and redact secrets in logs and diagnostics. No shared caching of personalized or uncertain responses. See docs/SECURITY-AND-CACHE.md.
- Start with TypeScript strict, native fetch or Hono, Workers Cache and secrets. Add D1 only when a concrete mapping/indexing requirement is proven; no additional infrastructure by default. Verify current official Cloudflare CLI guidance; use one CLI consistently (cf if supported, otherwise document Wrangler choice). No deployment or paid resource changes without explicit approval.
- Keep CPU bounded. No full dataset downloads, per-item network fanout, bulk image checks or large in-memory indexes on hot paths. Measure Worker CPU and p95 latency, not just elapsed local time. Cache validated public data only. Degrade safely on free quota exhaustion.
- Configuration UI: React/Vite static assets if needed; accessible responsive layout, minimal neutral palette, proper icons, no emojis, no decorative dashboard clutter. Only expose implemented controls.

## Workflow
1. Read README.md and all docs. Execute Phase 0 first. Inspect actual upstream sources, manifests and client contracts, not just README claims. Pin source commits and licenses.
2. Complete docs/RESEARCH.md using the supplied template. Document evidence, uncertainties and sanitized fixtures; reconcile plan with findings without expanding scope.
3. Implement only the milestone requested, keep changes small and testable. No speculative scaffolding of later features.
4. Run typecheck, lint, unit/integration tests and build once code exists. Record actual client tests separately; do not claim they passed if unavailable.
5. Report changes, tests, blockers, trade-offs and next milestone. Preserve the existing working setup until the replacement passes both clients.

## Definition of correctness
A missing field is preferable to a wrong one. A correct-looking metadata page is not proof of correct episode playback identity. Verify native/IMDb routes, scope, exact video IDs and client rendering separately. See docs/ACCEPTANCE-TESTS.md.
