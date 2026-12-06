import { describe, expect, it } from "vite-plus/test";

import { routeRequest } from "./route-request";

const origin = "https://flip7.example";
const party = `${origin}/parties/game-room`;

const route = async (request: Request) =>
  await routeRequest(request, {
    fetchApp: (appRequest) =>
      new Response(new URL(appRequest.url).search, {
        headers: { "Content-Security-Policy": "default-src 'self'" },
      }),
    fetchRoom: (roomRequest) =>
      roomRequest.headers.has("Upgrade")
        ? Response.json({
            origin: roomRequest.headers.get("Origin"),
            props: roomRequest.headers.get("x-partykit-props"),
            url: roomRequest.url,
          })
        : new Response(null, { status: 426 }),
  });

describe(routeRequest, () => {
  it.each(["create", "join"])(
    "preserves the %s shortcut and adds framing protection",
    async (action) => {
      const response = await route(new Request(`${origin}/?action=${action}`));

      expect(response.headers.get("Content-Security-Policy")).toBe(
        "default-src 'self', frame-ancestors 'none'"
      );
      expect(response.headers.get("X-Frame-Options")).toBe("DENY");
      await expect(response.text()).resolves.toBe(`?action=${action}`);
    }
  );

  it.each([
    {},
    { Origin: "null" },
    { Origin: "https://other.example" },
    { Origin: "http://flip7.example" },
    { Origin: "https://flip7.example:3000" },
  ])(
    "rejects a Room WebSocket with Origin headers %j",
    async (originHeaders) => {
      const headers = new Headers({ Upgrade: "websocket" });

      if (originHeaders.Origin !== undefined) {
        headers.set("Origin", originHeaders.Origin);
      }

      const response = await route(new Request(`${party}/ABCDE`, { headers }));

      expect(response.status).toBe(403);
    }
  );

  it("forwards a same-origin upgrade with the normalized code and query", async () => {
    const response = await route(
      new Request(`${party}/abcde?_pk=tab`, {
        headers: {
          Origin: origin,
          Upgrade: "WebSocket",
          "x-partykit-props": "{}",
        },
      })
    );

    expect(response.headers.get("X-Frame-Options")).toBeNull();
    await expect(response.json()).resolves.toStrictEqual({
      origin,
      props: null,
      url: `${party}/ABCDE?_pk=tab`,
    });
  });

  it("leaves ordinary Room requests to the Durable Object", async () => {
    const response = await route(new Request(`${party}/ABCDE`));

    expect(response.status).toBe(426);
  });

  it("returns 404 for an invalid code", async () => {
    const response = await route(new Request(`${party}/ABCDE/extra`));

    expect(response.status).toBe(404);
  });
});
