import cloudflareLint from "@cloudflare/oxlint-config/vite-plus";
import { cloudflare } from "@cloudflare/vite-plugin";
import solid from "@solidjs/vite-plugin";
import { fileRoutes } from "filesystem-routing/vite";
import { fontless } from "fontless";
import ultraciteFmt from "ultracite/oxfmt";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import landmines from "ultracite/oxlint/landmines";
import solidLint from "ultracite/oxlint/solid";
import vitestLint from "ultracite/oxlint/vitest";
import { defineConfig, lazyPlugins } from "vite-plus";

const reactRulesOff = Object.fromEntries(
  Object.keys(cloudflareLint.rules ?? {})
    .filter((rule) => rule.startsWith("react"))
    .map((rule) => [rule, "off"] as const)
);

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
            serverFunctions: true,
          }),
          fileRoutes({ types: true, codeSplitting: false }),
          fontless({ provider: "npm", defaults: { preload: true } }),
        ]
  ),
  optimizeDeps: { exclude: ["@ui-sdk/core"] },
  environments: {
    ssr: {
      optimizeDeps: {
        entries: ["worker/index.ts", "src/**/*.tsx"],
        include: [
          "@solidjs/start-devtools",
          "@solidjs/web/server-functions",
          "@solidjs/web/storage",
        ],
      },
    },
  },
  fmt: {
    ...ultraciteFmt,
    ignorePatterns: [...ultraciteFmt.ignorePatterns, ...ignoredByTools],
  },
  lint: {
    env: core.env,
    extends: [cloudflareLint, core, solidLint, vitestLint, landmines, antiSlop],
    ignorePatterns: [...core.ignorePatterns, ...ignoredByTools],
    options: { typeAware: true, typeCheck: true },
    rules: {
      ...reactRulesOff,
      "@nkzw/no-instanceof": "off",
      "eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              message: 'Import Vitest APIs from "vite-plus/test" instead.',
              name: "vitest",
            },
          ],
        },
      ],
      "quality/no-unknown-returns": "off",
    },
    overrides: [
      {
        files: ["**/*.test.ts"],
        rules: {
          "eslint/no-await-in-loop": "off",
          "quality/no-chained-type-assertions": "off",
        },
      },
      {
        files: ["worker/virtual-modules.d.ts"],
        rules: { "anti-slop/require-readable-spacing": "off" },
      },
    ],
  },
  staged: { "*": "vp check --fix" },
  test: { include: ["{src,worker}/**/*.test.ts"] },
});
