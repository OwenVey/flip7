"use server";

import { getRequestEvent } from "@solidjs/web";
import { env } from "cloudflare:workers";

import { normalizeCode } from "../game/protocol";
import { createRoomWithLimiter } from "./room-creation";

export const createRoom = async () =>
  await createRoomWithLimiter(getRequestEvent()?.request, {
    createRoom: async (code) =>
      await env.GAME_ROOM.getByName(code).create(code),
    rateLimiter: env.ROOM_CREATE_RATE_LIMITER,
    retryAfter: env.ROOM_CREATE_RETRY_AFTER,
  });

export const roomExists = async (rawCode: string) => {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- RPC callers can send non-string arguments.
  const code = typeof rawCode === "string" ? normalizeCode(rawCode) : null;

  return code !== null && (await env.GAME_ROOM.getByName(code).exists());
};
