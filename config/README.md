# Configuration inputs

Set these values in the ignored `.dev.vars` file during development. Use Worker secrets for the same required bindings if deployment is approved later.

| Binding | Value |
|---|---|
| `INSTALL_TOKEN` | A revocable random URL-safe value, such as 32 random bytes encoded as hex. |
| `AIOMETADATA_MANIFEST_URL` | Authorized HTTPS configured manifest ending in `/stremio/<profile>/manifest.json`. |
| `AIOMETADATA_ORIGIN` | Exact allowed HTTPS origin, with no trailing slash, path or query. |
| `ANISYNC_MANIFEST_URL` | Authorized HTTPS configured manifest ending in `/<profile>/manifest.json`. |
| `ANISYNC_ORIGIN` | Exact allowed HTTPS origin, with no trailing slash, path or query. |

An optional comma-separated `ANISYNC_WATCHLIST_CATALOGS` Worker text binding enables explicitly selected existing AniSync watchlists. Its default is empty in `cloudflare.config.ts`. Requests and responses remain private. Profile-bearing artwork references are omitted. Rotation of `INSTALL_TOKEN` requires installing the new local manifest URL in the client.
