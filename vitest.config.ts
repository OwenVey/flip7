import solid from "@solidjs/vite-plugin";
import { playwright } from "@vitest/browser-playwright";
import { fileRoutes } from "filesystem-routing/vite";
import { defineConfig } from "vitest/config";

import { cssOptions } from "./css.config.ts";

const domTests = ["src/**/*.test.tsx", "src/**/*.dom.test.ts"];
const browserTests = "src/**/*.browser.test.{ts,tsx}";
const artifacts = "test-artifacts/browser";

export default defineConfig({
  test: {
    allowOnly: false,
    attachmentsDir: `${artifacts}/attachments`,
    isolate: true,
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          include: ["*.test.ts", "{src,worker}/**/*.test.ts"],
          exclude: [...domTests, browserTests],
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
