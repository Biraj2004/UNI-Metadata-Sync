import { env } from "node:process";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";

// Local credential-bearing paths must stay out of Miniflare's traces.
env.X_LOCAL_EXPLORER = "false";
env.X_LOCAL_OBSERVABILITY = "false";

export default defineConfig({ plugins: [tailwindcss(), cloudflare()] });
