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
import { voidPlugin } from "void";

const ignoredByTools = [
  "/.agents/",
  "/.claude/skills/",
  "/.void/",
  "file-routes.d.ts",
  "void.lock.json",
];

export default defineConfig({
  // WARNING: the Cloudflare app plugin breaks Vitest; Node tests need no app plugins.
  plugins: lazyPlugins(() =>
    process.env.VITEST === "true"
      ? []
      : [
          ...voidPlugin(),
          solid({
            ssr: true,
          }),
          fileRoutes({ types: true, codeSplitting: false }),
          fontless({ provider: "npm", defaults: { preload: true } }),
        ]
  ),
  optimizeDeps: { exclude: ["@ui-sdk/core"] },
  fmt: {
    ...ultraciteFmt,
    ignorePatterns: [...(ultraciteFmt.ignorePatterns ?? []), ...ignoredByTools],
  },
  lint: {
    env: core.env,
    extends: [core, solidLint, vitestLint, landmines, antiSlop],
    ignorePatterns: ignoredByTools,
    options: { typeAware: true, typeCheck: true },
    overrides: [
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
  staged: { "*": "vp check --fix" },
  test: {
    include: ["{durable-objects,routes,src,worker}/**/*.test.ts"],
  },
});
