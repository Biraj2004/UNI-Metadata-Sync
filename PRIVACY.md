# Privacy Policy

Last updated: 7 December 2026

**UnifiedMeta** is built as a **stateless, zero-database metadata gateway** for Stremio and Nuvio. This policy explains what data passes through UnifiedMeta when you use a hosted instance or run your own deployment, how it is protected, and where third-party responsibilities begin.

## 1. No Database, Accounts, Cookies, or Analytics

- UnifiedMeta does **not** store user accounts, manifest URLs, install histories, catalog preferences, or watch history in any database, KV store, R2 bucket, or external service.
- The setup interface uses **no cookies**, **no analytics scripts**, **no fingerprinting**, and sets `Referrer-Policy: no-referrer`.
- Gateway builds disable Worker telemetry observability (`observability: { enabled: false }`) so request paths carrying encrypted `u2.` tokens are not exported to logs or analytics by the application configuration.

## 2. How Setup Links (`u2.`) Work

1. **Validation (`POST /api/inspect` / `POST /api/setup`):** When you submit your pre-configured **Primary AIOMetadata**, **Backup AIOMetadata**, and **AniSync** links, the Worker fetches those manifests in memory to verify their structure and supported capabilities. The setup routes do not persist the submitted URLs.
2. **Encrypted Sealing (`POST /api/setup`):** When you generate an install URL, UnifiedMeta compresses your optional watchlist setting and seals your three upstream manifest links inside the URL path itself (`/u2.<sealed>/manifest.json`) using **HKDF-SHA-256** key derivation and **AES-256-GCM** authenticated encryption keyed by the operator's server secret (`PUBLIC_SETUP_KEY`).
3. **Ephemeral Gateway Processing:** On addon requests (`manifest.json`, `catalog`, `meta`), the Worker decrypts the token in isolate memory solely to route that request to your upstream manifests.
4. **Tenant-scoped caching:** API and manifest responses, watchlists, empty misses, and errors use `Cache-Control: private, no-store`. Eligible non-empty metadata and catalog responses use private client caching and tenant-scoped internal caches. A local Worker isolate keeps a bounded in-memory cache. The Cloudflare Cache API can keep eligible data in the serving data center for up to 24 hours, subject to eviction and shorter freshness, date, and release rules. Cache keys use digests instead of raw installation or upstream URLs. Watchlist payloads are excluded from both caches.

## 3. Artwork & Payload Sanitization

- UnifiedMeta strips embedded playback `streams` fields and removes internal debug/raw artwork fields.
- If an upstream item returns an artwork URL containing embedded configuration or profile tokens, UnifiedMeta either omits it or extracts a verified safe `url=` / `fallback=` image URL from that same upstream item so clients do not expose private profile paths in image requests.

## 4. Third-Party Upstream Services

UnifiedMeta forwards catalog and metadata queries to the **upstream AIOMetadata and AniSync servers whose manifest links you supplied**:

- Your upstream manifest hosts receive the discovery, search, and metadata route requests needed to answer your client.
- If you explicitly opt in to forwarding upstream AniSync watchlists during setup, those catalogs are requested from the AniSync instance you configured.
- Where configured, enrichment can send title identifiers to Kitsu, TMDB, and MDBList to verify identity and fill metadata fields. Client artwork requests go to the image hosts named in the response.
- If you enable a custom poster template, the Worker sends the selected title IDs and the credentials supplied in that template to the configured poster provider. The client sees a signed UnifiedMeta image URL. Accepted images can be cached in the serving data center under a digest scoped to the installation.
- The privacy policies, retention practices, and logging behaviors of those upstream providers are governed strictly by their respective operators.

## 5. Revocation & Key Control

- **Replace or revoke install links:** Generating a new UnifiedMeta link supersedes old setup choices in your client. Because UnifiedMeta is stateless, anyone holding an earlier `u2.` URL can still query through it until its **1-year expiry** unless you rotate/reset your upstream AIOMetadata or AniSync profile links on their own dashboards, or the gateway operator rotates `PUBLIC_SETUP_KEY`.
- **Global invalidation (self-hosters / operators):** Rotating the `PUBLIC_SETUP_KEY` Worker secret immediately invalidates all previously issued `u1.` and `u2.` install URLs.

## 6. Contact

For privacy or data-handling questions regarding this project repository, contact the maintainer **Biraj Sarkar** (`birajsarkar67@gmail.com` or via [github.com/Biraj2004/UNI-Metadata-Sync](https://github.com/Biraj2004/UNI-Metadata-Sync)).

See the [security policy](SECURITY.md) for reporting and key rotation, and the [architecture](docs/ARCHITECTURE.md#caching-and-freshness) for cache eligibility and retention.
