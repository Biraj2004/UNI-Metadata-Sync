# Contributing to UnifiedMeta

Thank you for helping improve **UnifiedMeta**. Before opening an issue or pull request, please review the project scope, security guardrails, and verification steps below.

## License

UnifiedMeta is free software released under the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)** — see [LICENSE](LICENSE). By submitting a contribution, you agree that your work will be licensed under the same terms.

## Project Scope & Architectural Boundaries

To stay small, predictable, and deployable on **Cloudflare Workers Free**, changes must preserve these boundaries:

- **Stateless gateway only:** Keep runtime state sealed inside encrypted `u2.` tokens or Worker secrets. Do not introduce paid Workers plans, Containers, VPS dependencies, Redis, external databases, or background scrapers.
- **Identity fidelity:** Keep title IDs, display numbers, episode IDs, and video IDs distinct. Check current Backup eligibility and the verified series exception before changing fallback behavior. [Provider ownership and identity](docs/ARCHITECTURE.md#provider-ownership-and-identity)
- **Outside scope:** Watch history/progress tracking, tracker OAuth or write-back, playback/stream aggregation, custom poster compositing, or hosting bulk metadata databases.
- **No unverified upstream copying:** Inspect upstream interfaces rather than blindly copying proprietary or incompatible files. Honor all upstream licenses listed in [CREDITS.md](CREDITS.md).

## Security & Secret Hygiene

- **Never commit secrets or real user links:** Keep `.dev.vars`, production secrets, real AIOMetadata/AniSync manifest URLs, and generated `u1.`/`u2.` paths out of commits, issues, PRs, screenshots, fixtures, and tests.
- **Preserve SSRF and CSP guards:** Any changes to manifest validation, fetch logic, artwork projection, or `index.html` must maintain HTTPS origin checks, `redirect: "manual"`, response byte limits, `private, no-store` response headers, and the strict Content Security Policy in [`public/_headers`](public/_headers).
- **Use sanitized test fixtures:** Unit and regression tests in [`tests/`](tests/) must use synthetic `.example` / `.org` domains.

## Development Workflow

Use Node.js 24.22 or later in the Node 24 line to match CI. [Supported versions](package.json)

1. Fork or branch from `main`:
   ```powershell
   git checkout -b feat/your-change
   ```
2. Install dependencies and prepare local environment variables (optional for live upstream tests):
   ```powershell
   npm ci
   copy .dev.vars.example .dev.vars
   ```
3. Make focused, clean changes matching the strict TypeScript and Tailwind CSS v4 style.
4. Run all verification checks locally before pushing:
   ```powershell
   npm run typecheck
   npm run lint
   npm test
   npm run build
   npx cf deploy --dry-run
   ```
5. Follow the [local testing guide](docs/LOCAL-TESTING.md) for private configuration, isolated client profiles, and configured-provider checks. Record what passed and what remains unverified in the [compatibility report](docs/COMPATIBILITY-REPORT.md).

## Commit & Pull Request Guidelines

- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).
- Keep PRs tightly scoped with reproduction steps or test assertions covering any bugfix or protocol change.
- Review [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before participating in discussions.
