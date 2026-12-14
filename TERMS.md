# Terms of Use & Disclaimer

Last updated: 7 December 2026

By running, deploying, or using an instance of **UnifiedMeta**, you agree to these terms alongside the open-source license in [LICENSE](LICENSE).

## 1. Bring-Your-Own Pre-Configured Manifests

- **UnifiedMeta does not configure AIOMetadata or AniSync for you.** You are responsible for configuring your own Primary AIOMetadata, distinct Backup AIOMetadata, and AniSync instances (including catalog selection, API keys, and upstream preferences) on each addon's own dashboard before providing their manifest URLs.
- You represent that you have permission to use every upstream manifest URL you submit through UnifiedMeta.

## 2. Metadata & Discovery Gateway Only

- UnifiedMeta solely normalizes and routes Stremio-compatible catalog and metadata JSON responses (`manifest.json`, `catalog`, `meta`).
- UnifiedMeta does **not** host, store, index for streaming, proxy, transcode, or serve audio/video media files, torrents, streams, or playback resolvers. Users remain solely responsible for what client software and external addons they install or use alongside UnifiedMeta.

## 3. Acceptable Use & Abuse Prevention

When using any public or hosted UnifiedMeta instance, you agree not to:

- Submit localhost, loopback, private IPv4/IPv6 ranges, cloud metadata addresses, non-HTTPS links, or deceptive redirect endpoints (blocked automatically by SSRF and strict path guards).
- Circumvent per-IP setup rate limits, per-tenant request limits, or automated abuse protections, or replay unauthorized requests against someone else's sealed install URL.
- Misrepresent UnifiedMeta as an official service of Stremio, Nuvio, AIOMetadata, AniSync, Cloudflare, or any upstream metadata provider.

## 4. Upstream Availability & Attribution

- See the [privacy policy](PRIVACY.md) for sent data and retention, and the [security policy](SECURITY.md) for credential exposure or abuse reports.
- Metadata accuracy, artwork availability, uptime, and rate limits depend on your chosen upstream **AIOMetadata** and **AniSync** deployments as well as underlying community catalogs ([CREDITS.md](CREDITS.md)).
- Operators of hosted UnifiedMeta instances may enforce allowed upstream origins (`PUBLIC_AIO_ORIGINS`, `PUBLIC_ANI_ORIGINS`), rotate encryption keys, enforce fair-use quotas, or suspend public access at any time without prior notice.

## 5. License, No Warranty & Limitation of Liability

UnifiedMeta is licensed under the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)**. Consistent with Sections 15 and 16 of [LICENSE](LICENSE):

- THE SOFTWARE AND ANY HOSTED INSTANCE ARE PROVIDED **"AS IS"**, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, UPSTREAM COMPATIBILITY, OR NON-INFRINGEMENT.
- IN NO EVENT SHALL THE AUTHOR, MAINTAINERS, OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, OR CONSEQUENTIAL DAMAGES ARISING FROM USE OR INABILITY TO USE THE SOFTWARE OR ANY THIRD-PARTY UPSTREAM SERVICE.
