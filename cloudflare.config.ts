import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  worker: {
    name: "unifiedmeta",
    compatibilityDate: "2026-11-23",
    entrypoint,
    // Keep telemetry disabled so bearer tokens in install paths are never logged.
    observability: { enabled: false },
    assets: { runWorkerFirst: ["/api/*", "/poster"] },
    env: {
      // Optional comma-separated origin allowlists; leave empty or "*" for open public BYO setup.
      PUBLIC_AIO_ORIGINS: bindings.text(""),
      PUBLIC_ANI_ORIGINS: bindings.text(""),
      GATEWAY_TIMING: bindings.text(""),
      PUBLIC_SETUP_LIMIT: bindings.rateLimit({ namespace: "24087", simple: { period: 60, limit: 12 } }),
      PUBLIC_INSTALL_LIMIT: bindings.rateLimit({ namespace: "24088", simple: { period: 60, limit: 240 } }),
      PUBLIC_POSTER_LIMIT: bindings.rateLimit({ namespace: "24089", simple: { period: 60, limit: 240 } }),
      // Manage production PUBLIC_SETUP_KEY, TMDB_API_KEY, and MDBLIST_API_KEY in Cloudflare Dashboard
      // Variables & Secrets or via `cf workers secrets update` (`keepSecrets: true` preserves them without
      // blocking initial Git deploys; GatewayEnv fails closed until configured).
      ...(mode === "development" && {
        PUBLIC_SETUP_KEY: bindings.secret(),
        INSTALL_TOKEN: bindings.secret(),
        AIOMETADATA_MANIFEST_URL: bindings.secret(),
        AIOMETADATA_BACKUP_MANIFEST_URL: bindings.secret(),
        ANISYNC_MANIFEST_URL: bindings.secret(),
        AIOMETADATA_ORIGIN: bindings.secret(),
        AIOMETADATA_BACKUP_ORIGIN: bindings.secret(),
        ANISYNC_ORIGIN: bindings.secret(),
        ANISYNC_WATCHLIST_CATALOGS: bindings.text(""),
        TMDB_API_KEY: bindings.secret(),
        MDBLIST_API_KEY: bindings.secret(),
        POSTER_URL_TEMPLATE: bindings.secret(),
      }),
    },
  },
}));
