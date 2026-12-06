/// <reference types="@cloudflare/vitest-plugin/types" />

// oxlint-disable landmines-structure/colocated-tests -- GameRoom owns these tests; src/game only supplies the idle deadline.
import { evictDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { IDLE_EXPIRY_MS } from "../../src/game/timers";

describe("GameRoom in workerd", () => {
  it("restores a Room from SQLite after Durable Object eviction", async () => {
    const code = "ABCDE";
    const room = env.GAME_ROOM.getByName(code);

    await expect(room.create(code)).resolves.toBeTruthy();
    await evictDurableObject(room);

    await expect(room.exists()).resolves.toBeTruthy();
  });

  it("expires an idle Room when workerd delivers its scheduled alarm", async () => {
    const code = "FGHJK";
    const room = env.GAME_ROOM.getByName(code);
    const createdAt = Date.now();

    vi.setSystemTime(createdAt);

    try {
      await expect(room.create(code)).resolves.toBeTruthy();

      vi.setSystemTime(createdAt + IDLE_EXPIRY_MS);

      await expect(runDurableObjectAlarm(room)).resolves.toBeTruthy();
      await expect(room.exists()).resolves.toBeFalsy();

      await evictDurableObject(room);
      await expect(room.exists()).resolves.toBeFalsy();
    } finally {
      vi.useRealTimers();
    }
  });
});
