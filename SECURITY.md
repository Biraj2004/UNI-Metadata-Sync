# Security Policy

## Supported Versions

| Version / Branch | Security Support |
|---|---|
| `main` (`0.6.x`) | Active security fixes |

## Security Model Overview

<p align="center">
  <img src="assets/diagrams/security-stateless-setup.svg" alt="UnifiedMeta Stateless Encrypted Setup &amp; Security Guards" width="880" />
</p>

UnifiedMeta treats upstream configured manifest links as sensitive bearer credentials and applies defense-in-depth at every boundary:

- **Authenticated Encryption (`u2.` tokens):** Sealed install URLs use **HKDF-SHA-256** (`info: "unifiedmeta-v2"`) key derivation and **AES-256-GCM** with `PUBLIC_SETUP_KEY` (`src/install.ts`).
- **Single-Tenant Timing-Safe Auth:** Single-tenant fallback verifies `INSTALL_TOKEN` with SHA-256 + `crypto.subtle.timingSafeEqual`.
- **SSRF & Redirect Defense:** Rejects non-HTTPS URLs, custom ports, query parameters, path traversal, self-origin loops, IPv4/IPv6 literals, localhost, private/reserved TLDs (`.local`, `.internal`, `.localhost`), and fails closed on HTTP redirects (`redirect: "manual"`).
- **Same-Origin Setup Guards & Rate Limits:** `/api/inspect` and `/api/setup` enforce same-origin checks (`Origin` / `Sec-Fetch-Site`), strict JSON size caps, and Cloudflare rate limits (`PUBLIC_SETUP_LIMIT`, `PUBLIC_INSTALL_LIMIT`).
- **Response, L2 Cache & Artwork Hygiene:** `/api/*`, `/manifest.json`, watchlists, empty misses, and errors return `Cache-Control: private, no-store`. Discovery catalogs and non-empty metadata use `Cache-Control: private, max-age=..., stale-while-revalidate=...` strictly scoped per client plus a bounded tenant-isolated L1 LRU (`96` entries / `8 MB` max, evicted cleanly across UTC midnight) and PoP L2 `caches.default` using **SHA-256 hashed internal keys** containing zero tokens, watchlists, or upstream URLs, while stripping embedded `streams`, internal artwork fields, and credential-bearing poster URLs.
- **Strict Content Security Policy:** [`public/_headers`](public/_headers) locks down scripts, styles, images, manifests, connects (`'self'`), framing (`frame-ancestors 'none'`), and referrer leakage (`Referrer-Policy: no-referrer`).

The optional poster route checks the signed installation and template binding before contacting the custom provider. It bounds image size, checks raster headers, and applies a separate rate limit to uncached fetches. The Worker uses private client cache headers and keeps upstream credentials out of emitted poster URLs. [Poster architecture](docs/ARCHITECTURE.md#optional-custom-posters)

## Reporting a Vulnerability

Please report security issues responsibly—**do not open a public GitHub issue with live exploit details, secret tokens, or real private manifest URLs.**

- **Preferred:** Open a private report via [GitHub Security Advisories](https://github.com/Biraj2004/UNI-Metadata-Sync/security/advisories).
- **Direct contact:** Email **Biraj Sarkar** at `birajsarkar67@gmail.com` with subject `[UnifiedMeta Security]`.

Please include affected files/routes, reproduction steps using synthetic `.example` URLs only, and potential impact. Maintainer target acknowledgement is within 72 hours.

## Rotating keys after exposure

If `PUBLIC_SETUP_KEY` is exposed:

1. Generate a new 64-character hexadecimal secret.
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
2. Update `PUBLIC_SETUP_KEY` in Cloudflare **Settings → Variables and Secrets**. Existing `u1.` and `u2.` install URLs become invalid.
3. Have users generate fresh install URLs from the setup page.

If the private development `INSTALL_TOKEN` is exposed, replace that token in the affected environment and restart the local Worker. This revokes the old development route. Rotate affected provider links in their original dashboards when those credentials were exposed. [Privacy and revocation](PRIVACY.md#5-revocation--key-control) · [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
