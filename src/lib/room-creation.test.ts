import type { ResponseEnvelope } from "@solidjs/web";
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
import { describe, expect, it } from "vitest";

import { createRoomWithLimiter, roomCreateRateLimitKey } from "./room-creation";
import {
  ROOM_CREATE_FAILED_MESSAGE,
  ROOM_CREATE_RATE_LIMITED_MESSAGE,
} from "./room-creation-contract";

const createTestRequest = (headers: Record<string, string>) =>
  new Request("https://flip7.example/_server/data/createRoom", {
    headers: {
      Origin: "https://flip7.example",
      "Sec-Fetch-Site": "same-origin",
      ...headers,
    },
    method: "POST",
  });

describe(roomCreateRateLimitKey, () => {
  it("uses CF-Connecting-IP for IPv4 requests", () => {
    const request = createTestRequest({ "CF-Connecting-IP": "203.0.113.42" });

    expect(roomCreateRateLimitKey(request)).toBe("room-create:203.0.113.42");
  });

  it("normalizes IPv6 addresses to their /64 network prefix", () => {
    const first = createTestRequest({
      "CF-Connecting-IP": "2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd",
    });

    const second = createTestRequest({
      "CF-Connecting-IP": "2001:db8:0:1::2",
    });

    const otherNetwork = createTestRequest({
      "CF-Connecting-IP": "2001:db8:0:2::1",
    });

    expect(roomCreateRateLimitKey(first)).toBe("room-create:2001:db8:0:1::/64");
    expect(roomCreateRateLimitKey(second)).toBe(
      "room-create:2001:db8:0:1::/64"
    );
    expect(roomCreateRateLimitKey(otherNetwork)).toBe(
      "room-create:2001:db8:0:2::/64"
    );
  });

  it("unwraps IPv4-mapped IPv6 addresses to IPv4", () => {
    const dotted = createTestRequest({
      "CF-Connecting-IP": "::ffff:203.0.113.42",
    });

    const hex = createTestRequest({
      "CF-Connecting-IP": "::ffff:cb00:712a",
    });

    expect(roomCreateRateLimitKey(dotted)).toBe("room-create:203.0.113.42");
    expect(roomCreateRateLimitKey(hex)).toBe("room-create:203.0.113.42");
  });

  it.each(["::192.0.2.1", "::c000:201"])(
    "keeps IPv4-compatible IPv6 in its IPv6 network (%s)",
    (ip) => {
      const request = createTestRequest({ "CF-Connecting-IP": ip });

      expect(roomCreateRateLimitKey(request)).toBe("room-create:::/64");
    }
  );

  it.each([
    "[2001:db8::1]",
    "[2001:db8::1]:443",
    "203.0.113.42:443",
    "fe80::1%eth0",
    "203.0.113.42%eth0",
    "203.000.113.42",
    "0xcb00712a",
    "203.0.113.42, 203.0.113.43",
    "2001:db8::1::2",
  ])("uses the fallback bucket for a non-bare IP header (%s)", (ip) => {
    const request = createTestRequest({ "CF-Connecting-IP": ip });

    expect(roomCreateRateLimitKey(request)).toBe("room-create:unknown");
  });

  it("ignores untrusted forwarding headers and falls back cleanly", () => {
    const spoofedWithIp = createTestRequest({
      "CF-Connecting-IP": "198.51.100.7",
      "X-Forwarded-For": "203.0.113.99",
    });

    const spoofedWithoutIp = createTestRequest({
      "User-Agent": "attacker",
      "X-Forwarded-For": "203.0.113.99",
    });

    const blankIp = createTestRequest({ "CF-Connecting-IP": "   " });

    expect(roomCreateRateLimitKey(spoofedWithIp)).toBe(
      "room-create:198.51.100.7"
    );
    expect(roomCreateRateLimitKey(spoofedWithoutIp)).toBe(
      "room-create:unknown"
    );
    expect(roomCreateRateLimitKey(blankIp)).toBe("room-create:unknown");
    expect(roomCreateRateLimitKey(undefined)).toBe("room-create:unknown");
  });
});

describe(createRoomWithLimiter, () => {
  it("allows room creation and invokes GAME_ROOM once the rate limit succeeds", async () => {
    const limitKeys: string[] = [];
    const allocatedCodes: string[] = [];

    const code = await createRoomWithLimiter(
      createTestRequest({ "CF-Connecting-IP": "203.0.113.10" }),
      {
        createRoom: async (candidate) => {
          allocatedCodes.push(candidate);

          return await Promise.resolve(true);
        },
        generateCode: () => "ABCDE",
        retryAfterSeconds: 60,
        rateLimiter: {
          limit: async ({ key }) => {
            limitKeys.push(key);

            return await Promise.resolve({ success: true });
          },
        },
      }
    );

    expect(code).toBe("ABCDE");
    expect(limitKeys).toStrictEqual(["room-create:203.0.113.10"]);
    expect(allocatedCodes).toStrictEqual(["ABCDE"]);
  });

  it("checks the rate limit once across code-collision retries", async () => {
    const codes = ["ABCDE", "FGHJK", "KLMNP"];
    const attempts: string[] = [];
    let limitCalls = 0;

    const code = await createRoomWithLimiter(
      createTestRequest({ "CF-Connecting-IP": "203.0.113.11" }),
      {
        createRoom: async (candidate) => {
          attempts.push(candidate);

          return await Promise.resolve(attempts.length === 3);
        },
        generateCode: () => codes[attempts.length] ?? "ZZZZZ",
        retryAfterSeconds: 60,
        rateLimiter: {
          limit: async () => {
            limitCalls += 1;

            return await Promise.resolve({ success: true });
          },
        },
      }
    );

    expect(code).toBe("KLMNP");
    expect(limitCalls).toBe(1);
    expect(attempts).toStrictEqual(["ABCDE", "FGHJK", "KLMNP"]);
  });

  it("checks the rate limit once even when all creation attempts collide", async () => {
    let limitCalls = 0;
    let attempts = 0;

    await expect(
      createRoomWithLimiter(
        createTestRequest({ "CF-Connecting-IP": "203.0.113.12" }),
        {
          createRoom: async () => {
            attempts += 1;

            return await Promise.resolve(false);
          },
          generateCode: () => "ABCDE",
          retryAfterSeconds: 60,
          rateLimiter: {
            limit: async () => {
              limitCalls += 1;

              return await Promise.resolve({ success: true });
            },
          },
        }
      )
    ).rejects.toThrow(ROOM_CREATE_FAILED_MESSAGE);

    expect(limitCalls).toBe(1);
    expect(attempts).toBe(5);
  });

  it("denies creation with HTTP 429 before generating codes or calling GAME_ROOM", async () => {
    const limitKeys: string[] = [];
    let generatedCalls = 0;
    let gameRoomCalls = 0;
    let envelope: ResponseEnvelope | null = null;

    try {
      await createRoomWithLimiter(
        createTestRequest({ "CF-Connecting-IP": "203.0.113.20" }),
        {
          createRoom: async () => {
            gameRoomCalls += 1;

            return await Promise.resolve(true);
          },
          generateCode: () => {
            generatedCalls += 1;

            return "ABCDE";
          },
          retryAfterSeconds: 60,
          rateLimiter: {
            limit: async ({ key }) => {
              limitKeys.push(key);

              return await Promise.resolve({ success: false });
            },
          },
        }
      );
    } catch (error) {
      if (isResponseEnvelope(error)) {
        envelope = error;
      }
    }

    expect({
      gameRoomCalls,
      generatedCalls,
      limitKeys,
      message: envelope?.value instanceof Error ? envelope.value.message : null,
      retryAfter: envelope?.headers.get("Retry-After"),
      status: envelope?.status,
    }).toStrictEqual({
      gameRoomCalls: 0,
      generatedCalls: 0,
      limitKeys: ["room-create:203.0.113.20"],
      message: ROOM_CREATE_RATE_LIMITED_MESSAGE,
      retryAfter: "60",
      status: 429,
    });
  });

  it("enforces the limit across Solid server-function HTTP requests", async () => {
    let gameRoomCalls = 0;
    let remaining = 1;
    const seenKeys: string[] = [];
    const id = "room-creation-test-fn";

    registerServerFunction(
      id,
      async () =>
        await createRoomWithLimiter(getRequestEvent()?.request, {
          createRoom: async () => {
            gameRoomCalls += 1;

            return await Promise.resolve(true);
          },
          generateCode: () => "ABCDE",
          retryAfterSeconds: 60,
          rateLimiter: {
            limit: async ({ key }) => {
              seenKeys.push(key);

              if (remaining <= 0) {
                return await Promise.resolve({ success: false });
              }

              remaining -= 1;

              return await Promise.resolve({ success: true });
            },
          },
        })
    );

    const dispatch = async (ip: string) =>
      await handleServerFunctionRequest(
        new Request(`https://flip7.example/_server/data/${id}`, {
          headers: {
            "CF-Connecting-IP": ip,
            Origin: "https://flip7.example",
            "Sec-Fetch-Site": "same-origin",
          },
          method: "POST",
        }),
        {
          createEvent: (request) => createRequestEvent(request),
          provideEvent: provideRequestEvent,
        }
      );

    const allowed = await dispatch("203.0.113.55");
    const denied = await dispatch("203.0.113.55");
    const deniedError = await decodeResponse(denied);

    expect(allowed.status).toBe(200);
    await expect(decodeResponse(allowed)).resolves.toBe("ABCDE");
    expect({
      errorHeader: denied.headers.get(ERROR_HEADER),
      gameRoomCalls,
      retryAfter: denied.headers.get("Retry-After"),
      seenKeys,
      status: denied.status,
    }).toStrictEqual({
      errorHeader: "true",
      gameRoomCalls: 1,
      retryAfter: "60",
      seenKeys: ["room-create:203.0.113.55", "room-create:203.0.113.55"],
      status: 429,
    });
    expect(deniedError).toBeInstanceOf(Error);
    expect(deniedError).toMatchObject({
      message: ROOM_CREATE_RATE_LIMITED_MESSAGE,
    });
  });
});
