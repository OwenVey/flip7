import { describe, expect, it } from "vite-plus/test";

import { withServerConnectionId } from "./connection-id";

describe(withServerConnectionId, () => {
  it("drops non-numeric protocol values", () => {
    const request = new Request(
      "https://flip7.test/parties/game-room/ABCDE?protocol=invalid"
    );

    expect(
      new URL(withServerConnectionId(request, "server-id").url).search
    ).toBe("?_pk=server-id");
  });
});
