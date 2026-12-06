import { defineConfig } from "void/config";

export default defineConfig({
  cloudflare: {
    name: "flip7",
    observability: { enabled: true },
    preview_urls: true,
    workers_dev: false,
  },
  inference: {
    appType: "void",
  },
  routing: {
    headers: {
      "/*": [
        "Content-Security-Policy: frame-ancestors 'none'",
        "X-Frame-Options: DENY",
      ],
    },
  },
  worker: {
    compatibility_date: "2026-07-22",
    compatibility_flags: ["nodejs_compat"],
  },
});
