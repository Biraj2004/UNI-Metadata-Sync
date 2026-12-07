## Summary

<!-- Describe what this change does and why. -->

## Related Milestone / Issue

<!-- Link any issue, bug, or milestone context. -->

## Checklist

- [ ] No real manifest URLs, `.dev.vars` secrets, `PUBLIC_SETUP_KEY`, or generated `u1.` / `u2.` install tokens included anywhere
- [ ] All tests use sanitized synthetic fixtures (`*.example` / `*.org`)
- [ ] `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npx cf deploy --dry-run` pass cleanly
- [ ] Preserves Cloudflare Workers Free limits, SSRF/origin/redirect checks, strict CSP (`public/_headers`), and `private, no-store` response headers
- [ ] Documentation (`README.md`, `CREDITS.md`, and applicable `docs/`) updated if user-facing behavior or contracts changed
- [ ] Contributions are licensed under **GNU AGPL-3.0-or-later** (`LICENSE`)
