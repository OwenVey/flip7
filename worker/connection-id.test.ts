import { describe, expect, it } from "vite-plus/test";

import { withServerConnectionId } from "./connection-id";

describe(withServerConnectionId, () => {
  it("keeps only the server-generated connection ID and numeric protocol version", () => {
    const request = new Request(
      "https://flip7.test/parties/game-room/ABCDE?_pk=someone-else&_pk=another-id&protocol=1&x=1",
      { headers: { Upgrade: "websocket" } }
    );

    const rewritten = withServerConnectionId(request, "server-id");
    const url = new URL(rewritten.url);

    expect(url.searchParams.getAll("_pk")).toStrictEqual(["server-id"]);
    expect(url.search).toBe("?_pk=server-id&protocol=1");
    expect(rewritten.headers.get("Upgrade")).toBe("websocket");
  });

  it("drops non-numeric protocol values", () => {
    const request = new Request(
      "https://flip7.test/parties/game-room/ABCDE?protocol=invalid"
    );

    expect(
      new URL(withServerConnectionId(request, "server-id").url).search
    ).toBe("?_pk=server-id");
  });

  it("adds an ID when the client sent none", () => {
    const request = new Request("https://flip7.test/parties/game-room/ABCDE");

    expect(
      new URL(
        withServerConnectionId(request, "server-id").url
      ).searchParams.get("_pk")
    ).toBe("server-id");
  });
});
