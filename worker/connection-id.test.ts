import { describe, expect, it } from "vitest";

import { withServerConnectionId } from "./connection-id";

describe(withServerConnectionId, () => {
  it("keeps only the server-generated connection ID", () => {
    const request = new Request(
      "https://flip7.test/parties/game-room/ABCDE?_pk=someone-else&_pk=another-id&x=1",
      { headers: { Upgrade: "websocket" } }
    );

    const rewritten = withServerConnectionId(request, "server-id");
    const url = new URL(rewritten.url);

    expect(url.searchParams.getAll("_pk")).toStrictEqual(["server-id"]);
    expect(url.search).toBe("?_pk=server-id");
    expect(rewritten.headers.get("Upgrade")).toBe("websocket");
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
