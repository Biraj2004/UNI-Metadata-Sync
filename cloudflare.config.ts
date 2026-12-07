import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  worker: {
    name: "unifiedmeta",
    compatibilityDate: "2026-11-23",
    entrypoint,
    // Keep telemetry disabled so bearer tokens in install paths are never logged.
    observability: { enabled: false },
    assets: { runWorkerFirst: ["/api/*"] },
    env: {
      PUBLIC_SETUP_KEY: bindings.secret(),
      // Optional comma-separated origin allowlists; leave empty or "*" for open public BYO setup.
      PUBLIC_AIO_ORIGINS: bindings.text(""),
      PUBLIC_ANI_ORIGINS: bindings.text(""),
      PUBLIC_SETUP_LIMIT: bindings.rateLimit({ namespace: "24087", simple: { period: 60, limit: 12 } }),
      PUBLIC_INSTALL_LIMIT: bindings.rateLimit({ namespace: "24088", simple: { period: 60, limit: 240 } }),
      ...(mode === "development" && {
        INSTALL_TOKEN: bindings.secret(),
        AIOMETADATA_MANIFEST_URL: bindings.secret(),
        AIOMETADATA_BACKUP_MANIFEST_URL: bindings.secret(),
        ANISYNC_MANIFEST_URL: bindings.secret(),
        AIOMETADATA_ORIGIN: bindings.secret(),
        AIOMETADATA_BACKUP_ORIGIN: bindings.secret(),
        ANISYNC_ORIGIN: bindings.secret(),
        ANISYNC_WATCHLIST_CATALOGS: bindings.text(""),
      }),
    },
  },
}));
