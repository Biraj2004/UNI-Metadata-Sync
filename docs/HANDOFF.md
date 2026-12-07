# UnifiedMeta handoff

Updated 7 December 2026. This file is the starting point for a new Codex conversation. Read [AGENTS.md](../AGENTS.md) and check Git and the local servers before relying on recorded state.

## Current milestone

- Phase 0 research and local Phase 1 implementation are complete. [Research and source pins](RESEARCH.md) · [Implementation plan](IMPLEMENTATION-PLAN.md)
- The Worker aggregates reviewed catalogs and forwards search and metadata from configured AIOMetadata and AniSync. The last local run advertised 20 catalogs. IMDb and regular title routes use AIOMetadata. Native Kitsu uses AniSync. Both preserve returned video IDs and ordering. [Architecture](ARCHITECTURE.md)
- The local snapshot passed typecheck, lint, 13 fixture tests, `cf build`, 10 direct-to-gateway metadata comparisons and five live catalog comparisons. An isolated NuvioWebEnhanced guest profile installed the addon and opened all ten metadata dialogs. The tests covered both Bleach routes, continuous episodes and a rendered filler label, Breaking Bad specials, TYBW cours and distinct Demon Slayer entries. [Compatibility report](COMPATIBILITY-REPORT.md)

## Decisions and open checks

- One Cloudflare Free Worker, native fetch and pinned `cf`. Only validated routing capabilities stay in per-isolate memory for 60 seconds. Configured content stays private/no-store. There is no mapping database, new infrastructure or deployed Worker.
- Shared IMDb/TVDB IDs do not establish arc equivalence. Keep native video IDs even when the title route uses a different namespace. Phase 1 uses a token-prefixed manifest and resource routes. Alias rewriting, equivalent-scope fallback, a separate health endpoint and episode corrections are outside the implemented routes.
- Bleach's native search poster timed out in the sampled browser while direct AniSync and gateway catalog art matched. The backdrop and episode imagery rendered. Preserve this as a browser/image-delivery investigation, with no confirmed gateway defect.
- Stock Stremio Web guest preview produced no recorded Worker response. Stock installation and rendering, Nuvio Mobile/TV, decorated badges, deployed quota behavior, Worker CPU and p95 remain pending. Consult local `PROJECT-CONTEXT.md` for the user's earlier client observations and settings.

## Resume locally

- Primary repo: `npm ci`, then `npm run dev` on [127.0.0.1:8787](http://127.0.0.1:8787/). The authenticated manifest is `/<INSTALL_TOKEN>/manifest.json`. Read local secret inputs from ignored `.dev.vars` and keep them out of output and commits.
- Reference client: `npm run dev` in `NuvioWebEnhanced`. The verified preview was [localhost:3000](http://localhost:3000/). Use its normal Addons settings through a disposable guest browser session. [Setup, checks and Stremio steps](LOCAL-TESTING.md)
- Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` and, with private local bindings and the Worker running, `npm run test:live`.

## Git and next work

- Primary remote is `origin` in `Biraj2004/UNI-Metadata-Sync`. Phase 0 research is `71a18f2`, the Worker is `7771335`, the Phase 1 report is `76f8c8e` and the artwork evidence is `b9078fa`. These were verified on `origin/feat/phase-1-gateway`. The current branch tip may include a newer handoff commit. Check `git status --short --branch` and `git log -5 --oneline`.
- Continue with the outstanding stock-client baseline in an isolated profile. Capture one reproducible metadata defect and its exact source and episode scope before proposing a Phase 2 correction. Start Phase 2 or deployment only after the user authorizes that milestone.
