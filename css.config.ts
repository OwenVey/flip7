import type { CSSOptions } from "vite";

export const cssOptions = {
  transformer: "lightningcss",
  lightningcss: {
    drafts: { customMedia: true },
    targets: {},
  },
} satisfies CSSOptions;
