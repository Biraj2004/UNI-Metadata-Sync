import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "unifiedmeta",
    compatibilityDate: "2026-11-23",
    entrypoint,
    observability: { enabled: false },
    env: {
      INSTALL_TOKEN: bindings.secret(),
      AIOMETADATA_MANIFEST_URL: bindings.secret(),
      ANISYNC_MANIFEST_URL: bindings.secret(),
      AIOMETADATA_ORIGIN: bindings.secret(),
      ANISYNC_ORIGIN: bindings.secret(),
      ANISYNC_WATCHLIST_CATALOGS: bindings.text(""),
    },
  },
});
