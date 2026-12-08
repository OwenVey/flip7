import { isResponseEnvelope } from "@solidjs/web";
import { describe, expect, it } from "vite-plus/test";

import type { RoomCreationDeps } from "./room-creation";
import { createRoomWithLimiter, roomCreateRateLimitKey } from "./room-creation";
import { ROOM_CREATE_FAILED_MESSAGE } from "./room-creation-contract";

const createTestRequest = (ip?: string, path = "createRoom") => {
  const headers = new Headers({
    Origin: "https://flip7.example",
    "Sec-Fetch-Site": "same-origin",
    "X-Forwarded-For": "198.51.100.99",
  });

  if (ip !== undefined) {
    headers.set("CF-Connecting-IP", ip);
  }

  return new Request(`https://flip7.example/_server/data/${path}`, {
    headers,
    method: "POST",
  });
};

interface FakeCalls {
  created: string[];
  generated: number;
  keys: string[];
}

const fakeDeps = ({ allowed = Infinity, collisions = 0 } = {}) => {
  const calls: FakeCalls = { created: [], generated: 0, keys: [] };

  const deps: RoomCreationDeps = {
    createRoom: async (code) => {
      calls.created.push(code);

      return await Promise.resolve(calls.created.length > collisions);
    },
    generateCode: () => {
      calls.generated += 1;

      return `CODE${calls.generated}`;
    },
    rateLimiter: {
      limit: async ({ key }) => {
        calls.keys.push(key);

        return await Promise.resolve({ success: calls.keys.length <= allowed });
      },
    },
    retryAfter: "10",
  };

  return { calls, deps };
};

describe(roomCreateRateLimitKey, () => {
  it.each([["::ffff:cb00:712a", "203.0.113.42"]])(
    "keys %s as %s",
    (ip, key) => {
      expect(roomCreateRateLimitKey(createTestRequest(ip))).toBe(
        `room-create:${key}`
      );
    }
  );

  it.each(["fe80::1%eth0"])(
    "uses the fallback bucket for a non-bare IP header (%j)",
    (ip) => {
      expect(roomCreateRateLimitKey(createTestRequest(ip))).toBe(
        "room-create:unknown"
      );
    }
  );
});

describe(createRoomWithLimiter, () => {
  it("checks the limit once, then retries code collisions", async () => {
    const { calls, deps } = fakeDeps({ collisions: 2 });

    await expect(
      createRoomWithLimiter(createTestRequest("203.0.113.10"), deps)
    ).resolves.toBe("CODE3");
    expect(calls).toStrictEqual({
      created: ["CODE1", "CODE2", "CODE3"],
      generated: 3,
      keys: ["room-create:203.0.113.10"],
    });
  });

  it("checks the limit once when every attempt collides", async () => {
    const { calls, deps } = fakeDeps({ collisions: Infinity });

    await expect(
      createRoomWithLimiter(createTestRequest("203.0.113.12"), deps)
    ).rejects.toThrow(ROOM_CREATE_FAILED_MESSAGE);
    expect(calls.keys).toHaveLength(1);
    expect(calls.created).toHaveLength(5);
  });

  it("denies before generating codes or calling GAME_ROOM", async () => {
    const { calls, deps } = fakeDeps({ allowed: 0 });

    await expect(
      createRoomWithLimiter(createTestRequest("203.0.113.20"), deps)
    ).rejects.toSatisfy(isResponseEnvelope);
    expect(calls).toStrictEqual({
      created: [],
      generated: 0,
      keys: ["room-create:203.0.113.20"],
    });
  });
});
