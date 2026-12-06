import { defineHandler } from "void";

import GameRoom from "../../../durable-objects/game-room";
import RoomCreateRateLimiter, {
  ROOM_CREATE_RATE_LIMIT,
} from "../../../durable-objects/room-create-rate-limiter";
import {
  createRoomWithLimiter,
  RoomCreateRateLimitedError,
} from "../../../src/lib/room-creation";
import { ROOM_CREATE_FAILED_MESSAGE } from "../../../src/lib/room-creation-contract";

const PERIOD_MS = ROOM_CREATE_RATE_LIMIT.period * 1000;

export const POST = defineHandler(async (c) => {
  try {
    const code = await createRoomWithLimiter(c.req.raw, {
      createRoom: async (candidate) =>
        await GameRoom.get(candidate).create(candidate),
      rateLimiter: {
        limit: async ({ key }) =>
          await RoomCreateRateLimiter.get(key).limit(
            ROOM_CREATE_RATE_LIMIT.limit,
            PERIOD_MS
          ),
      },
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
