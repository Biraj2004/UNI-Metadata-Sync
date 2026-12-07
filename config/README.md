# Configuration inputs

## Production deployment (Cloudflare Workers Free)

| Binding | Type | Description |
|---|---|---|
| `PUBLIC_SETUP_KEY` | Secret (required) | 64-character hex key (32 random bytes) used with HKDF-SHA-256 + AES-256-GCM to encrypt private install URLs. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. |
| `PUBLIC_AIO_ORIGINS` | Text (optional) | Comma-separated HTTPS origin allowlist for AIOMetadata. Leave empty or `*` for open public bring-your-own setup (SSRF and private-network guards remain enforced). |
| `PUBLIC_ANI_ORIGINS` | Text (optional) | Comma-separated HTTPS origin allowlist for AniSync. Leave empty or `*` for open public bring-your-own setup. |
| `PUBLIC_SETUP_LIMIT` | Rate Limit | Built-in Cloudflare Workers Free rate-limiting binding (`12` requests / `60s` per client IP) protecting `/api/inspect` and `/api/setup`. |
| `PUBLIC_INSTALL_LIMIT` | Rate Limit | Built-in Cloudflare Workers Free rate-limiting binding (`240` requests / `60s` per tenant). |

## Local development bindings (`.dev.vars`)

Copy `.dev.vars.example` to the ignored `.dev.vars` file for local `npm run dev` and `npm run test:live`:

| Binding | Value |
|---|---|
| `PUBLIC_SETUP_KEY` | 64-char hex secret for public setup encryption tests. |
| `INSTALL_TOKEN` | Optional revocable random URL-safe value (43–128 chars) for single-tenant live checks. |
| `AIOMETADATA_MANIFEST_URL` | Authorized HTTPS configured primary AIOMetadata link ending in `/stremio/<profile>/manifest.json`. |
| `AIOMETADATA_BACKUP_MANIFEST_URL` | Optional different configured AIOMetadata link for backup failover tests. |
| `AIOMETADATA_ORIGIN` | Exact allowed HTTPS origin for `AIOMETADATA_MANIFEST_URL`. |
| `AIOMETADATA_BACKUP_ORIGIN` | Optional exact allowed HTTPS origin for `AIOMETADATA_BACKUP_MANIFEST_URL` when hosted on a different domain. |
| `ANISYNC_MANIFEST_URL` | Authorized HTTPS configured AniSync link ending in `/<profile>/manifest.json`. |
| `ANISYNC_ORIGIN` | Exact allowed HTTPS origin for `ANISYNC_MANIFEST_URL`. |
| `ANISYNC_WATCHLIST_CATALOGS` | Optional comma-separated watchlist catalog IDs enabled in single-tenant mode. |

Requests and responses remain `private, no-store`. Credential-bearing artwork URLs are omitted or replaced with verified safe original image URLs from the same item. Rotating `PUBLIC_SETUP_KEY` invalidates previously minted `u1.` / `u2.` install URLs.
