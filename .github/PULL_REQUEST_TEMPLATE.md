## Summary

<!-- Describe what this change does and why. -->

## Related Milestone / Issue

<!-- Link any issue, bug, or milestone context. -->

## Checklist

- [ ] No real manifest URLs, `.dev.vars` secrets, `PUBLIC_SETUP_KEY`, or generated `u1.` / `u2.` install tokens included anywhere
- [ ] Committed fixtures and published test results use synthetic URLs and sanitized data
- [ ] `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npx cf deploy --dry-run` pass cleanly
- [ ] Preserves Cloudflare Workers Free limits, SSRF/origin/redirect checks, strict CSP (`public/_headers`), and `private, no-store` response headers
- [ ] Applicable documentation, cross-links, and diagrams match the behavior and evidence in this change
- [ ] Contributions are licensed under **GNU AGPL-3.0-or-later** (`LICENSE`)
