import { cloudflare } from "@cloudflare/vite-plugin";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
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
import type { CSSOptions, Plugin } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";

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

const cssOptions = {
  transformer: "lightningcss",
  lightningcss: {
    drafts: { customMedia: true },
    targets: {},
  },
} satisfies CSSOptions;

const SSR_HANDLER = "virtual:solid-ssr-handler";

const unusedSsrHandler: Plugin = {
  name: "test-unused-ssr-handler",
  resolveId: (id) => (id === SSR_HANDLER ? `\0${SSR_HANDLER}` : null),
  load: (id) =>
    id === `\0${SSR_HANDLER}`
      ? 'export default { fetch() { throw new Error("Use Playwright to test SSR."); } };'
      : null,
};

const domTests = ["src/**/*.test.tsx", "src/**/*.dom.test.ts"];
const browserTests = "src/**/*.browser.test.{ts,tsx}";
const workersTests = "worker/**/*.workers.test.ts";
const artifacts = "test-artifacts/browser";

const ignoredByTools = ["/.agents/", "/.claude/skills/", "file-routes.d.ts"];

export default defineConfig({
  // WARNING: the Cloudflare app plugin breaks Vitest; each test project brings its own.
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
    ],
  },
  staged: {
    "*": "vp check --fix",
  },
  test: {
    allowOnly: false,
    attachmentsDir: `${artifacts}/attachments`,
    isolate: true,
    projects: [
      {
        test: {
          name: "node",
          include: ["{src,worker}/**/*.test.ts"],
          exclude: [...domTests, browserTests, workersTests],
        },
      },
      {
        plugins: [cloudflareTest({ config: true }), unusedSsrHandler],
        test: {
          name: "workers",
          include: [workersTests],
        },
      },
      {
        plugins: [
          solid({
            diagnostics: true,
            serverFunctions: { devMiddleware: false },
          }),
          fileRoutes(),
        ],
        test: {
          name: "dom",
          environment: "jsdom",
          pool: "forks",
          include: domTests,
          exclude: [browserTests],
          setupFiles: ["./vitest-setup.ts"],
        },
      },
      {
        plugins: [solid({ diagnostics: true })],
        css: cssOptions,
        test: {
          name: "browser",
          include: [browserTests],
          setupFiles: ["./vitest-browser-setup.ts"],
          browser: {
            enabled: true,
            headless: true,
            instances: [{ browser: "chromium" }],
            provider: playwright(),
            screenshotDirectory: `${artifacts}/screenshots`,
            trace: {
              mode: "retain-on-failure",
              tracesDir: `${artifacts}/traces`,
            },
          },
        },
      },
    ],
  },
});
