import { defineHandler } from "void";

import GameRoom from "../../../durable-objects/game-room";
import { normalizeCode } from "../../../src/game/protocol";

export const GET = defineHandler(async (c) => {
  const code = normalizeCode(c.req.param("code") ?? "");
  const exists = code !== null && (await GameRoom.get(code).exists());

  return { exists };
});
