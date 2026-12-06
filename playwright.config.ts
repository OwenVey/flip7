import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;
const BASE_URL = `http://localhost:${PORT}`;
const IS_CI = Boolean(process.env.CI) && process.env.CI !== "false";

export default defineConfig({
  forbidOnly: IS_CI,
  outputDir: "test-artifacts/e2e",
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  reporter: IS_CI ? [["github"], ["list"]] : "list",
  retries: 0,
  testDir: "e2e",
  testMatch: "*.e2e.test.ts",
  use: {
    baseURL: BASE_URL,
    // WARNING: a cached service worker could serve an old build to a later run, so tests load the network copy.
    serviceWorkers: "block",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `vp preview --port ${PORT} --strictPort`,
    reuseExistingServer: !IS_CI,
    url: BASE_URL,
  },
});
