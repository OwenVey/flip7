import { defineHandler } from "void";

import GameRoom from "../../../durable-objects/game-room";
import { normalizeCode, ROOM_PARTY } from "../../../src/game/protocol";

const PARTY_PATH = `/parties/${ROOM_PARTY}/`;

export const GET = defineHandler(async (c) => {
  const code = normalizeCode(c.req.param("code") ?? "");

  if (code === null) {
    return new Response("Not found", { status: 404 });
  }

  const request = c.req.raw;
  const url = new URL(request.url);

  if (
    request.headers.get("Upgrade")?.toLowerCase() === "websocket" &&
    request.headers.get("Origin") !== url.origin
  ) {
    return new Response("Forbidden", { status: 403 });
  }

  url.pathname = `${PARTY_PATH}${code}`;

  const routed = new Request(url, request);
  routed.headers.delete("x-partykit-props");
  routed.headers.set("x-partykit-room", code);
  routed.headers.set("x-partykit-namespace", ROOM_PARTY);

  return await GameRoom.get(code).fetch(routed);
});
