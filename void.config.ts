import { defineConfig } from "void/config";

import { ROOM_CREATE_RATE_LIMIT } from "./src/lib/room-creation-contract";

export default defineConfig({
  cloudflare: {
    name: "flip7",
    observability: { enabled: true },
    preview_urls: true,
    ratelimits: [
      {
        name: "ROOM_CREATE_RATE_LIMITER",
        namespace_id: "1001",
        simple: ROOM_CREATE_RATE_LIMIT,
      },
    ],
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
