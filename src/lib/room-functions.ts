"use server";

import { getRequestEvent } from "@solidjs/web";
import { env } from "cloudflare:workers";

import { normalizeCode } from "../game/protocol";
import { createRoomWithLimiter } from "./room-creation";

// oxlint-disable-next-line react-doctor/server-auth-actions -- Room creation is public by design.
export const createRoom = async () =>
  await createRoomWithLimiter(getRequestEvent()?.request, {
    createRoom: async (code) =>
      await env.GAME_ROOM.getByName(code).create(code),
    rateLimiter: env.ROOM_CREATE_RATE_LIMITER,
    retryAfterSeconds: env.ROOM_CREATE_RATE_LIMIT_PERIOD_SECONDS,
  });

export const roomExists = async (rawCode: string) => {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- RPC callers can send non-string arguments.
  const code = typeof rawCode === "string" ? normalizeCode(rawCode) : null;

  return code !== null && (await env.GAME_ROOM.getByName(code).exists());
};
