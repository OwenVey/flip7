import { cloudflare } from "@cloudflare/vite-plugin";
import solid from "@solidjs/vite-plugin";
import { fileRoutes } from "filesystem-routing/vite";
import { fontless } from "fontless";
import type { FontlessOptions } from "fontless";
import ultraciteFmt from "ultracite/oxfmt";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import { jsPluginSettings, selectJsPlugins } from "ultracite/oxlint/js-plugins";
import landmines from "ultracite/oxlint/landmines";
import solidLint from "ultracite/oxlint/solid";
import vitestLint from "ultracite/oxlint/vitest";
import { defineConfig, lazyPlugins } from "vite-plus";

/**
 * Fontless reads the faces from the @fontsource packages and writes metric
 * fallbacks for each weight the styles set, so text keeps its width when the
 * web font swaps in. Big Shoulders Display only renders card/score numerals,
 * so it is subsetted to those glyphs at build time.
 */
export const fontlessOptions = {
  provider: "npm",
  throwOnError: true,
  defaults: { preload: true },
  experimental: { disableLocalFallbacks: true },
  families: [
    {
      name: "Inter Variable",
      provider: "npm",
      fallbackInstances: [{ weight: 600 }, { weight: 700 }, { weight: 800 }],
    },
    {
      name: "Big Shoulders Display Variable",
      provider: "npm",
      glyphs: "0123456789+×—",
      fallbackInstances: [{ weight: 600 }, { weight: 900 }],
    },
    {
      name: "Bungee",
      provider: "npm",
    },
  ],
} satisfies FontlessOptions;

const ignoredByTools = ["/.agents/", "/.claude/skills/", "file-routes.d.ts"];

export default defineConfig({
  // WARNING: the Cloudflare app plugin breaks Vitest; Node tests need no app plugins.
  plugins: lazyPlugins(() =>
    process.env.VITEST === "true"
      ? []
      : [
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
        ]
  ),
  css: {
    transformer: "lightningcss",
    lightningcss: {
      drafts: { customMedia: true },
      targets: {},
    },
  },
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
  fmt: {
    ...ultraciteFmt,
    ignorePatterns: [...(ultraciteFmt.ignorePatterns ?? []), ...ignoredByTools],
  },
  lint: {
    env: core.env,
    extends: [
      core,
      solidLint,
      vitestLint,
      selectJsPlugins(["react-doctor"]),
      landmines,
      antiSlop,
    ],
    ignorePatterns: [...ignoredByTools, "**/*.gen.*", "dist"],
    jsPlugins: [
      "eslint-plugin-solid",
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    ],
    settings: jsPluginSettings,
    options: { typeAware: true, typeCheck: true },
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    overrides: [
      {
        files: ["src/routes/**"],
        rules: { "react-doctor/only-export-components": "off" },
      },
      {
        files: ["**/*.test.ts"],
        rules: { "eslint/no-await-in-loop": "off" },
      },
      {
        files: ["worker/*.test.ts"],
        rules: { "landmines-structure/colocated-tests": "off" },
      },
    ],
  },
  staged: {
    "*": "vp check --fix",
  },
  test: {
    include: ["{src,worker}/**/*.test.ts"],
  },
});
