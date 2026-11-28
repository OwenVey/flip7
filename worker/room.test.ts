// oxlint-disable eslint/max-classes-per-file -- The classes model the PartyServer and socket APIs.
// oxlint-disable landmines-structure/colocated-tests -- GameRoom owns these transport and persistence regressions.
// oxlint-disable landmines-testing/no-test-doubles, anti-slop/no-module-mocking -- Inject storage and socket failures at the platform boundary.
// oxlint-disable anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- The harness supplies the platform methods GameRoom uses.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClientMessage } from "../src/game/client-message";
import type { ServerMessage } from "../src/game/protocol";
import {
  parseServerMessage,
  ROOM_MISSING_CLOSE_CODE,
} from "../src/game/protocol";
import type { Admission, StoredRoom } from "../src/game/room";
import { IDLE_EXPIRY_MS } from "../src/game/timers";
import { GameRoom } from "./room";
import type { RoomStorage } from "./room-store";

// @ts-expect-error This stand-in implements only the PartyServer methods GameRoom invokes.
vi.mock(import("partyserver"), () => ({
  Server: class {
    ctx: TestContext;

    constructor(ctx: TestContext) {
      this.ctx = ctx;
    }

    getConnection(id: string) {
      return this.ctx.connections.get(id);
    }

    getConnections() {
      return [...this.ctx.connections.values()].filter(
        (socket) => socket.readyState === WebSocket.OPEN
      );
    }
  },
}));

type SocketState = Admission | { retired: true } | null;

class TestSocket {
  id: string;
  state: SocketState = null;
  readyState: number = WebSocket.OPEN;
  frames: ServerMessage[] = [];
  closes: number[] = [];
  failSend = false;
  failClose = false;
  failSetState = false;

  constructor(id: string) {
    this.id = id;
  }

  setState(state: SocketState) {
    if (this.failSetState) {
      throw new Error("Attachment failed");
    }

    this.state = state;
  }

  send(frame: string) {
    if (this.failSend) {
      throw new Error("Send failed");
    }

    const message = parseServerMessage(frame);

    if (!message) {
      throw new Error("Invalid Room message");
    }

    this.frames.push(message);
  }

  close(code: number) {
    if (this.failClose) {
      throw new Error("Close failed");
    }

    this.closes.push(code);
    this.readyState = WebSocket.CLOSED;
  }

  latestState() {
    return this.frames.findLast((frame) => frame.type === "state")?.room;
  }

  welcome() {
    const welcome = this.frames.findLast(
      (message) => message.type === "welcome"
    );

    if (!welcome) {
      throw new Error("Expected a welcome");
    }

    return welcome;
  }
}

interface TestContext {
  connections: Map<string, TestSocket>;
  storage: RoomStorage;
  blockConcurrencyWhile: (run: () => Promise<void>) => void;
  getWebSocketAutoResponseTimestamp: () => null;
  setWebSocketAutoResponse: () => void;
}

const harness = async () => {
  vi.stubGlobal(
    "WebSocketRequestResponsePair",
    class HeartbeatPair {
      readonly kind = "auto-response";
    }
  );
  let record: StoredRoom | undefined;
  let alarm: number | null = null;
  let initialized: Promise<void> | undefined;
  let nextFailure: "put" | "deleteAll" | undefined;

  const runWrite = async (
    write: NonNullable<typeof nextFailure>,
    apply: () => void
  ) => {
    await Promise.resolve();

    if (write === nextFailure) {
      nextFailure = undefined;
      throw storageFailure;
    }

    apply();
  };

  const storage = {
    deleteAll: async () => {
      await runWrite("deleteAll", () => {
        record = undefined;
        alarm = null;
      });
    },
    get: async (_key: string) => structuredClone(await Promise.resolve(record)),
    getAlarm: async () => await Promise.resolve(alarm),
    put: async (_key: string, next: StoredRoom) => {
      await runWrite("put", () => {
        record = structuredClone(next);
      });
    },
    setAlarm: async (at: number) => {
      alarm = await Promise.resolve(at);
    },
    transaction: async (run) => {
      await run(storage);
    },
  } satisfies RoomStorage;

  const ctx: TestContext = {
    blockConcurrencyWhile: (run) => {
      initialized = run();
    },
    connections: new Map(),
    getWebSocketAutoResponseTimestamp: () => null,
    setWebSocketAutoResponse: () => {},
    storage,
  };

  // SAFETY: The context provides the methods GameRoom uses, and the test Server ignores Env.
  const room = new GameRoom(ctx as unknown as DurableObjectState, {} as Env);
  await initialized;

  const socket = (id: string) => {
    const ws = new TestSocket(id);
    ctx.connections.set(id, ws);
    // SAFETY: TestSocket provides the connection methods GameRoom uses.
    room.onConnect(ws as unknown as Parameters<GameRoom["onConnect"]>[0]);

    return ws;
  };

  const message = async (ws: TestSocket, data: ClientMessage) => {
    // SAFETY: TestSocket provides the connection methods GameRoom uses.
    await room.onMessage(
      ws as unknown as Parameters<GameRoom["onMessage"]>[0],
      JSON.stringify(data)
    );
  };

  const join = async (id: string, token: string | null = null) => {
    const ws = socket(id);
    await message(ws, { name: id, token, type: "join" });

    return ws;
  };

  return {
    fail: (write: NonNullable<typeof nextFailure>) => {
      nextFailure = write;
    },
    join,
    message,
    remove: async (ws: TestSocket) => {
      ctx.connections.delete(ws.id);
      ws.readyState = WebSocket.CLOSED;

      // SAFETY: TestSocket provides the connection methods GameRoom uses.
      await room.onClose(ws as unknown as Parameters<GameRoom["onClose"]>[0]);
    },
    room,
    socket,
    storage,
  };
};

const storageFailure = new Error("Storage unavailable");

describe(GameRoom, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("can retry creation after a failed save", async () => {
    const { fail, room } = await harness();
    fail("put");

    await expect(room.create("ABCDE")).rejects.toThrow(storageFailure);
    expect(room.exists()).toBeFalsy();
    await expect(room.create("ABCDE")).resolves.toBeTruthy();
    expect(room.exists()).toBeTruthy();
  });

  it("does not admit a failed join or lose the next broadcast after a failed save", async () => {
    const { fail, join, message, room, socket } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    const visitor = socket("Visitor");
    const joinRequest = { name: "Visitor", token: null, type: "join" } as const;

    fail("put");
    await message(visitor, joinRequest);
    expect(visitor.frames.at(-1)?.type).toBe("preview");
    await message(visitor, { type: "sync" });
    expect(visitor.frames.at(-1)?.type).toBe("preview");

    await message(host, { text: "First chat", type: "chat" });
    fail("put");
    await message(host, { text: "Lost draft", type: "chat" });
    await message(host, { text: "Saved chat", type: "chat" });

    expect(host.frames.at(-1)).toMatchObject({
      lists: { log: { after: 2, entries: [{ text: "Saved chat" }], seq: 3 } },
      room: { players: [expect.objectContaining({ name: "Host" })] },
    });

    await message(visitor, joinRequest);
    expect(visitor.latestState()?.players).toHaveLength(2);
  });

  it("keeps a Seat and its token when an explicit leave fails to clear the Room", async () => {
    const { fail, join, message, room } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    const { playerId, token } = host.welcome();
    const leaveRequest = { type: "leave" } as const;
    await message(host, { type: "addBot" });
    fail("deleteAll");

    await message(host, leaveRequest);
    expect(room.exists()).toBeTruthy();

    const sibling = await join("Sibling", token);
    expect(sibling.welcome()).toMatchObject({ playerId, token });
    await message(host, leaveRequest);
    expect(room.exists()).toBeFalsy();
    expect(sibling.closes).toHaveLength(1);
  });

  it("retries idle expiry after a failed clear with a visitor still connected", async () => {
    const { fail, room, socket } = await harness();
    const now = vi.spyOn(Date, "now");
    await room.create("ABCDE");
    const visitor = socket("Visitor");
    now.mockReturnValue(Date.now() + IDLE_EXPIRY_MS);
    fail("deleteAll");

    await expect(room.onAlarm()).rejects.toThrow(storageFailure);
    expect(room.exists()).toBeTruthy();
    expect(visitor.closes).toStrictEqual([]);

    await room.onAlarm();
    expect(room.exists()).toBeFalsy();
    expect(visitor.closes).toStrictEqual([ROOM_MISSING_CLOSE_CODE]);
  });

  it("takes the Host offline after a failed send and continues the broadcast if close also fails", async () => {
    const { join, message, room, storage } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    const guest = await join("Guest");

    host.failSend = true;
    host.failClose = true;
    await message(guest, { text: "Hello", type: "chat" });

    expect(
      guest.frames.filter((frame) => frame.type === "state").at(-2)?.lists.log
        ?.entries
    ).toMatchObject([{ text: "Hello" }]);
    expect(guest.latestState()?.players[0]?.connected).toBeFalsy();
    const stored = await storage.get("room");
    expect(stored?.hostLeftAt).toBeTypeOf("number");

    await message(host, { playerId: guest.welcome().playerId, type: "kick" });
    expect(guest.latestState()?.players).toHaveLength(2);
  });

  it("keeps a player online after a failed send when another Seat survives", async () => {
    const { join, message, room, storage } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    const sibling = await join("Sibling", host.welcome().token);
    const guest = await join("Guest");

    host.failSend = true;
    await message(guest, { text: "Hello", type: "chat" });

    expect(host.closes).toStrictEqual([1011]);
    expect(sibling.frames.at(-1)).toMatchObject({
      lists: { log: { entries: [{ text: "Hello" }] } },
    });
    expect(guest.latestState()?.players[0]?.connected).toBeTruthy();
    await expect(storage.get("room")).resolves.toMatchObject({
      hostLeftAt: null,
    });
  });

  it("confirms a committed move after a send failure and token rejoin", async () => {
    const { join, message, room } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    const guest = await join("Guest");
    const { playerId, token } = host.welcome();
    const requestId = crypto.randomUUID();

    host.failSend = true;
    await message(host, { requestId, type: "start" });

    expect(guest.latestState()?.phase).not.toBe("lobby");
    const rejoined = await join("Returning", token);
    expect(rejoined.welcome()).toMatchObject({
      lastRequestId: requestId,
      playerId,
      token,
    });
  });

  it("retries presence after a close callback's save fails", async () => {
    const { fail, join, message, remove, room } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    const guest = await join("Guest");
    fail("put");

    await expect(remove(host)).rejects.toThrow(storageFailure);
    expect(guest.latestState()?.players[0]?.connected).toBeTruthy();

    await message(guest, { type: "sync" });
    expect(guest.latestState()?.players[0]?.connected).toBeFalsy();
  });

  it("rejects a move whose save fails so the browser can retry it", async () => {
    const { fail, join, message, room } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    await join("Guest");
    const requestId = crypto.randomUUID();
    fail("put");

    await message(host, { requestId, type: "start" });
    expect(host.frames.at(-1)).toMatchObject({ requestId, type: "rejected" });
    expect(host.latestState()?.phase).toBe("lobby");

    const retryId = crypto.randomUUID();
    await message(host, { requestId: retryId, type: "start" });
    expect(host.frames).toContainEqual({
      requestId: retryId,
      type: "accepted",
    });
  });

  it("handles a message after a failed departure save and retries the departure", async () => {
    const { fail, join, message, remove, room } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    const guest = await join("Guest");
    fail("put");
    await expect(remove(host)).rejects.toThrow(storageFailure);

    fail("put");
    await message(guest, { text: "Still here", type: "chat" });

    expect(guest.latestState()?.players[0]?.connected).toBeFalsy();

    const logged = guest.frames.flatMap((frame) =>
      frame.type === "state" ? (frame.lists.log?.entries ?? []) : []
    );

    expect(
      logged.some((entry) => "text" in entry && entry.text === "Still here")
    ).toBeTruthy();
  });

  it("drops a socket whose admission can't be written and takes the player offline", async () => {
    const { join, room, socket, message } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");
    const visitor = socket("Visitor");
    visitor.failSetState = true;

    await message(visitor, { name: "Visitor", token: null, type: "join" });

    expect(visitor.closes).toStrictEqual([1011]);
    expect(host.latestState()?.players).toMatchObject([
      { connected: true, name: "Host" },
      { connected: false, name: "Visitor" },
    ]);
  });

  it("keeps a player's chat limit across Room saves", async () => {
    const { join, message, room } = await harness();
    await room.create("ABCDE");
    const host = await join("Host");

    for (const text of ["One", "Two", "Three", "Four"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop, react-doctor/async-await-in-loop -- Each chat saves before the next is sent.
      await message(host, { text, type: "chat" });
    }

    expect(host.frames.at(-1)?.type).toBe("state");
    await message(host, { text: "Five", type: "chat" });
    expect(host.frames.at(-1)).toMatchObject({ type: "error" });
  });
});
