import { cloudflare } from "@cloudflare/vite-plugin";
import solid from "@solidjs/vite-plugin";
import { fileRoutes } from "filesystem-routing/vite";
import { fontless } from "fontless";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

import { cssOptions } from "./css.config.ts";
import { fontlessOptions } from "./fonts.config.ts";
import { pwaOptions } from "./pwa.config.ts";

export default defineConfig({
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    solid({
      start: { document: "src/document.tsx" },
      ssr: true,
      serverFunctions: { devMiddleware: false },
      extensions: [".jsx", ".tsx"],
      diagnostics: true,
    }),
    fileRoutes({ types: true }),
    fontless(fontlessOptions),
    VitePWA(pwaOptions),
  ],
  css: cssOptions,
  optimizeDeps: {
    exclude: ["@ui-sdk/core"],
  },
  server: {
    port: 3000,
  },
  build: {
    target: "esnext",
    assetsInlineLimit: 0,
  },
});
