import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;
const BASE_URL = `http://localhost:${PORT}`;
const IS_CI = Boolean(process.env.CI) && process.env.CI !== "false";

export default defineConfig({
  forbidOnly: IS_CI,
  outputDir: "test-artifacts/e2e",
  reporter: IS_CI ? [["github"], ["list"]] : "list",
  testDir: "e2e",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: BASE_URL,
    trace: "retain-on-failure",
  },
  webServer: {
    command: `vp preview --port ${PORT} --strictPort`,
    reuseExistingServer: !IS_CI,
    url: BASE_URL,
  },
});
