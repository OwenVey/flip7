import { defineConfig } from "@playwright/test";

const PORT = 4173;
const BASE_URL = `http://localhost:${PORT}`;
const IS_CI = Boolean(process.env.CI) && process.env.CI !== "false";

export default defineConfig({
  forbidOnly: IS_CI,
  fullyParallel: true,
  reporter: IS_CI ? [["github"], ["list"]] : "list",
  testDir: "e2e",
  use: {
    baseURL: BASE_URL,
    channel: IS_CI ? "chrome" : undefined,
    trace: "retain-on-failure",
  },
  webServer: {
    command: `vp preview --port ${PORT} --strictPort`,
    reuseExistingServer: !IS_CI,
    url: BASE_URL,
  },
  workers: IS_CI ? 1 : undefined,
});
