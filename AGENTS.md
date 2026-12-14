# UnifiedMeta — repository instructions

## Start here

- Read [HANDOFF.md](docs/HANDOFF.md) and inspect the current tree, branch and remote before editing. Use the [implementation plan](docs/IMPLEMENTATION-PLAN.md) for scope, [architecture](docs/ARCHITECTURE.md) for current contracts and [compatibility report](docs/COMPATIBILITY-REPORT.md) for actual test evidence.
- Read local `docs/PROJECT-CONTEXT.md` and `docs/PROJECT-SPEC.md` when present. The transferred context records requirements and user observations. Resolve historical status, assumptions and conflicts using the current source, tests, [Phase 0 research](docs/RESEARCH.md) and latest user instructions. Reuse completed research and verify the parts affected by a change.
- `UNI-Metadata-Sync` is the development target. `NuvioWebEnhanced` is the localhost integration client and `nuvio-google-search` is a reference extension. Read their instructions when inspecting them. Use temporary local runtime and isolated client state for tests. Changes, commits and pushes in either reference repository require explicit authorization.

## Product boundaries

- Maintain one Stremio-compatible manifest backed by the existing configured AIOMetadata and AniSync services. Expose only implemented metadata and catalog resources. Preserve catalog type, extras, order, pagination and safe artwork. Namespace catalog IDs only and translate them back exactly.
- Prefer correct identity over completeness and speed. Keep title identity, display numbering, episode identity and video ID distinct. Retain native IDs and exact video IDs. Change mappings only with scope-specific, episode-level evidence and client validation. Preserve native data or return unavailable on ambiguity. Reuse compatible source and datasets after checking pinned versions, licenses, terms and attribution.
- Existing clients and integrations own playback, streams, watch history, continue watching and tracking. Keep those systems, tracker OAuth/write-back, watch-state inference, image generation/processing and a comprehensive metadata database outside this project. Forward opted-in existing watchlist catalogs and decorated artwork only when safe.

## Hosting and private data

- Use one strict TypeScript Cloudflare Free Worker and the pinned `cf` workflow. No paid plans, VM/VPS, Docker, Redis, mandatory paid API or external compute/database owned by the project. Add infrastructure only for a demonstrated need and within Free limits. Deployment or resource provisioning requires explicit approval.
- Use ignored `.dev.vars` or Worker secrets for configured manifest URLs and the revocable installation token. Keep configuration authorization separate if added. Enforce exact HTTPS origins and path shapes, bounded fetches and fail-closed redirect handling. Never expose or commit credentials, private addon URLs, raw private responses or credential-bearing artwork. Keep configured data out of shared caches.
- Bound concurrency and payload sizes. Avoid hot-path bulk datasets, per-item network fanout and image probes. Measure Worker CPU and p95 latency before any production readiness claim. Record host quota failures separately from application and upstream errors.

## Engineering and delivery

1. Implement only the requested milestone. Keep code small, readable and tested. Use sanitized fixtures, run typecheck, lint, tests and build, and run applicable live upstream and client checks using [LOCAL-TESTING.md](docs/LOCAL-TESTING.md). Use isolated profiles and preserve the working installed setup. For mobile performance, record the network profile, request completion, artwork loading and client rendering separately using the [phone benchmark](docs/COMPATIBILITY-REPORT.md#phone-network-benchmark--14-december-2026) as the comparison reference.
2. Update [HANDOFF.md](docs/HANDOFF.md) after each meaningful milestone. Keep progress, limitations and the next task there, with detailed findings in the existing topical documents. Use `docs/ACCEPTANCE-TESTS.md` and `docs/MAPPING-RULES.md` when available locally.
3. Inspect staged files for secrets and artifacts. Commit tested milestones separately with Conventional Commits and push only the requested primary branch to its configured remote. Verify the remote tip. Avoid force-pushes, automatic merges and automatic deployments.
