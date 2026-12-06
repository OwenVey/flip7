import { describe, expect, it } from "vite-plus/test";

import { routeRoomRequest } from "./route-room-request";

const origin = "https://flip7.example";
const party = `${origin}/parties/game-room`;

const route = async (request: Request) =>
  await routeRoomRequest(request, (roomRequest) =>
    roomRequest.headers.has("Upgrade")
      ? Response.json({
          origin: roomRequest.headers.get("Origin"),
          props: roomRequest.headers.get("x-partykit-props"),
          url: roomRequest.url,
        })
      : new Response(null, { status: 426 })
  );

describe(routeRoomRequest, () => {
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

  it.each([
    `${party}/ABCDE/extra`,
    `${party}/AB`,
    `${origin}/parties/other/ABCDE`,
  ])("returns 404 for %s", async (url) => {
    const response = await route(new Request(url));

    expect(response.status).toBe(404);
  });

  it("returns 404 when no Durable Object takes the request", async () => {
    const response = await routeRoomRequest(
      new Request(`${party}/ABCDE`),
      () => null
    );

    expect(response.status).toBe(404);
  });
});
