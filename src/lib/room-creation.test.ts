import {
  createRequestEvent,
  getRequestEvent,
  isResponseEnvelope,
} from "@solidjs/web";
import { decodeResponse } from "@solidjs/web/server-functions/client";
import {
  ERROR_HEADER,
  handleServerFunctionRequest,
  registerServerFunction,
} from "@solidjs/web/server-functions/server";
import { provideRequestEvent } from "@solidjs/web/storage";
import { describe, expect, it } from "vite-plus/test";

import type { RoomCreationDeps } from "./room-creation";
import { createRoomWithLimiter, roomCreateRateLimitKey } from "./room-creation";
import {
  ROOM_CREATE_FAILED_MESSAGE,
  ROOM_CREATE_RATE_LIMITED_MESSAGE,
} from "./room-creation-contract";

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
  it.each([
    ["203.0.113.42", "203.0.113.42"],
    ["2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd", "2001:db8:0:1::/64"],
    ["2001:db8:0:1::2", "2001:db8:0:1::/64"],
    ["2001:db8:0:2::1", "2001:db8:0:2::/64"],
    ["::ffff:203.0.113.42", "203.0.113.42"],
    ["::ffff:cb00:712a", "203.0.113.42"],
    ["::c000:201", "::/64"],
  ])("keys %s as %s", (ip, key) => {
    expect(roomCreateRateLimitKey(createTestRequest(ip))).toBe(
      `room-create:${key}`
    );
  });

  it.each([
    "",
    "   ",
    "[2001:db8::1]",
    "[2001:db8::1]:443",
    "203.0.113.42:443",
    "fe80::1%eth0",
    "203.0.113.42%eth0",
    "203.000.113.42",
    "0xcb00712a",
    "203.0.113.42, 203.0.113.43",
    "2001:db8::1::2",
  ])("uses the fallback bucket for a non-bare IP header (%j)", (ip) => {
    expect(roomCreateRateLimitKey(createTestRequest(ip))).toBe(
      "room-create:unknown"
    );
  });

  it("ignores X-Forwarded-For without CF-Connecting-IP", () => {
    expect(roomCreateRateLimitKey(createTestRequest())).toBe(
      "room-create:unknown"
    );
    expect(roomCreateRateLimitKey(undefined)).toBe("room-create:unknown");
  });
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

  it("returns 429 with Retry-After over Solid server-function HTTP", async () => {
    const { calls, deps } = fakeDeps({ allowed: 1 });
    const id = "room-creation-test-fn";

    registerServerFunction(
      id,
      async () => await createRoomWithLimiter(getRequestEvent()?.request, deps)
    );

    const dispatch = async () =>
      await handleServerFunctionRequest(createTestRequest("203.0.113.55", id), {
        createEvent: (request) => createRequestEvent(request),
        provideEvent: provideRequestEvent,
      });

    const allowed = await dispatch();
    const denied = await dispatch();

    expect(allowed.status).toBe(200);
    await expect(decodeResponse(allowed)).resolves.toBe("CODE1");
    expect({
      errorHeader: denied.headers.get(ERROR_HEADER),
      retryAfter: denied.headers.get("Retry-After"),
      status: denied.status,
    }).toStrictEqual({ errorHeader: "true", retryAfter: "10", status: 429 });
    await expect(decodeResponse(denied)).resolves.toHaveProperty(
      "message",
      ROOM_CREATE_RATE_LIMITED_MESSAGE
    );
    expect(calls.created).toStrictEqual(["CODE1"]);
  });
});
