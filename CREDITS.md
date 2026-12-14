# Credits & Upstream Attribution

UnifiedMeta is a stateless bring-your-own-manifest gateway and setup website created and maintained by **Biraj Sarkar** ([Biraj2004](https://github.com/Biraj2004) · [iambiraj.vercel.app](https://iambiraj.vercel.app)).

UnifiedMeta does not host media files, store user configurations, or claim authorship of upstream metadata providers. All upstream data structures, catalog feeds, artwork, and client compatibility contracts belong to their respective creators and open-source maintainers:

## Upstream Addons & Docs

For the pinned revisions and license evidence behind these acknowledgments, see the [Phase 0 source inventory](docs/RESEARCH.md#source-revisions-and-licenses).

- **AIOMetadata**
  - Release upstream inspected (`v4.2.3`): [cedya77/aiometadata](https://github.com/cedya77/aiometadata) — AGPL-3.0-or-later with FSL-1.1-ALv2 modules.
  - Earlier upstream snapshot referenced in Phase 0: [FromDerik/AIOMetadata](https://github.com/FromDerik/AIOMetadata) — MIT.
  - Public setup and instance documentation: [ElfHosted AIOMetadata Docs](https://docs.elfhosted.com/app/aiometadata/).
- **AniSync**
  - Upstream creator and addon (`v1.5.3` observed live): [atharvkharbade/anisync-addon](https://github.com/atharvkharbade/anisync-addon) — MIT.
  - Community background thread: [r/StremioAddons creator announcement](https://www.reddit.com/r/StremioAddons/comments/1tyslue/anisync_realtime_myanimelist_anilist_sync_with/).

## Protocol & Client Ecosystems

- **Stremio Addon Protocol & SDK**
  - [Stremio/stremio-addon-sdk](https://github.com/Stremio/stremio-addon-sdk) and [Stremio/stremio-core](https://github.com/Stremio/stremio-core) — MIT.
- **Nuvio Clients**
  - [NuvioMedia/NuvioMobile](https://github.com/NuvioMedia/NuvioMobile) and [NuvioMedia/NuvioTV](https://github.com/NuvioMedia/NuvioTV) — GPL-3.0, used for client playback/episode-ID behavior compatibility research alongside the local `NuvioWebEnhanced` integration workspace.

## Mapping Research References (Non-Bundled)

UnifiedMeta avoids bundling external bulk mapping databases into the runtime Worker, while compatibility architecture decisions were informed by these public community projects:

- [Fribb/anime-lists](https://github.com/Fribb/anime-lists)
- [Anime-Lists/anime-lists](https://github.com/Anime-Lists/anime-lists)
- [manami-project/anime-offline-database](https://github.com/manami-project/anime-offline-database) — ODbL 1.0 / DbCL 1.0
- [AniZip](https://github.com/AniZip)

## Platform, Build & UI Stack

- **Cloudflare Workers & Static Assets** ([cf CLI](https://developers.cloudflare.com/workers/))
- **Tailwind CSS v4** (`@tailwindcss/vite`, MIT)
- **Vite+** (`vite-plus`, MIT) & **TypeScript**

## Brand Identity & Maintainer

- Geometric monogram, PWA/favicon set, OpenGraph/Twitter social images, addon visuals, and brand guidelines board live in [`assets/brand/`](assets/brand/) and [`public/`](public/).
- Created and maintained by **Biraj Sarkar** ([GitHub](https://github.com/Biraj2004) · [Portfolio](https://iambiraj.vercel.app) · [X](https://x.com/birajdev2004)).
