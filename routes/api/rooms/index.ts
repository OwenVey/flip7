import { defineHandler } from "void";

import GameRoom from "../../../durable-objects/game-room";
import {
  createRoomWithLimiter,
  RoomCreateRateLimitedError,
} from "../../../src/lib/room-creation";
import {
  ROOM_CREATE_FAILED_MESSAGE,
  ROOM_CREATE_RATE_LIMIT,
} from "../../../src/lib/room-creation-contract";

export const POST = defineHandler(async (c) => {
  try {
    const code = await createRoomWithLimiter(c.req.raw, {
      createRoom: async (candidate) =>
        await GameRoom.get(candidate).create(candidate),
      rateLimiter: c.env.ROOM_CREATE_RATE_LIMITER,
      retryAfter: String(ROOM_CREATE_RATE_LIMIT.period),
    });

    return { code };
  } catch (error) {
    if (error instanceof RoomCreateRateLimitedError) {
      return c.json(
        { error: error.message },
        {
          headers: { "Retry-After": error.retryAfter },
          status: error.status,
        }
      );
    }

    return c.json({ error: ROOM_CREATE_FAILED_MESSAGE }, { status: 500 });
  }
});
