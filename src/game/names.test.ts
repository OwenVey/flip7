import { describe, expect, it } from "vite-plus/test";

import { sameName } from "./names";

describe(sameName, () => {
  it("treats a name with a hidden joiner as the name without it", () => {
    expect(sameName("An‍a", "ana")).toBeTruthy();
    expect(sameName("Ana", "Ben")).toBeFalsy();
  });
});
