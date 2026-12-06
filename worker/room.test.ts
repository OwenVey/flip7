// oxlint-disable eslint/max-classes-per-file -- The classes model the PartyServer and socket APIs.
// oxlint-disable landmines-structure/colocated-tests -- GameRoom owns the wiring from PartyServer onto the Room.
// oxlint-disable landmines-testing/no-test-doubles, anti-slop/no-module-mocking -- Stand in for PartyServer and Durable Object storage at the platform boundary.
// oxlint-disable anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- The harness supplies the platform methods GameRoom uses.
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { ClientMessage } from "../src/game/client-message";
import {
  parseServerMessage,
  PROTOCOL_QUERY_PARAM,
  PROTOCOL_VERSION,
  REJOIN_SUBPROTOCOL_PREFIX,
  RELOAD_REQUIRED_CLOSE_CODE,
  ROOM_SUBPROTOCOL,
} from "../src/game/protocol";
import type { ServerMessage } from "../src/game/protocol";
import type { Admission } from "../src/game/stored-room";
import { withServerConnectionId } from "./connection-id";
import { fakeStorage } from "./fake-room-storage";
import { GameRoom } from "./room";
import type { RoomStorage } from "./room-store";

// @ts-expect-error This stand-in implements only the PartyServer methods GameRoom invokes.
vi.mock(import("partyserver"), () => ({
  Server: class {
    ctx: TestContext;

    constructor(ctx: TestContext) {
      this.ctx = ctx;
    }

    fetch(request: Request) {
      this.ctx.upgrades.push(request);

      return new Response("Upgraded");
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

type SocketState =
  | { admission: Admission | null; protocol: number }
  | { retired: true }
  | null;

class TestSocket {
  id: string;
  state: SocketState = null;
  readyState: number = WebSocket.OPEN;
  frames: ServerMessage[] = [];
  closes: number[] = [];
  failSetState = false;
  failClose = false;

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
}

interface TestContext {
  connections: Map<string, TestSocket>;
  upgrades: Request[];
  storage: RoomStorage & {
    kv: {
      delete: (key: string) => boolean;
      list: () => Iterable<[string, true]>;
      put: (key: string, value: true) => void;
    };
  };
  blockConcurrencyWhile: (run: () => Promise<void>) => void;
  getWebSocketAutoResponseTimestamp: () => null;
  setWebSocketAutoResponse: () => void;
}

const asConnection = (ws: TestSocket) =>
  // SAFETY: TestSocket provides the connection methods GameRoom uses.
  ws as unknown as Parameters<GameRoom["onConnect"]>[0];

const harness = async () => {
  vi.stubGlobal(
    "WebSocketRequestResponsePair",
    class HeartbeatPair {
      readonly kind = "auto-response";
    }
  );
  const fake = fakeStorage();
  let initialized: Promise<void> | undefined;

  const retired = new Map<string, true>();

  const storage = {
    ...fake.storage,
    deleteAll: async () => {
      await fake.storage.deleteAll();
      retired.clear();
    },
    kv: {
      delete: (key: string) => retired.delete(key),
      list: () => retired,
      put: (key: string, value: true) => retired.set(key, value),
    },
  };

  const ctx: TestContext = {
    blockConcurrencyWhile: (run) => {
      initialized = run();
    },
    connections: new Map(),
    getWebSocketAutoResponseTimestamp: () => null,
    setWebSocketAutoResponse: () => {},
    storage,
    upgrades: [],
  };

  const wake = async () => {
    // SAFETY: The context provides the methods GameRoom uses, and the test Server ignores Env.
    const woken = new GameRoom(ctx as unknown as DurableObjectState, {} as Env);
    await initialized;

    return woken;
  };

  let room = await wake();

  const socket = async (
    id: string,
    protocol: number | null = PROTOCOL_VERSION
  ) => {
    const ws = new TestSocket(id);
    ctx.connections.set(id, ws);

    const query =
      protocol === null ? "" : `?${PROTOCOL_QUERY_PARAM}=${protocol}`;

    await room.onConnect(asConnection(ws), {
      request: withServerConnectionId(
        new Request(`https://flip7.test/parties/game-room/ABCDE${query}`),
        id
      ),
    });

    return ws;
  };

  const message = async (ws: TestSocket, data: ClientMessage) => {
    await room.onMessage(asConnection(ws), JSON.stringify(data));
  };

  const join = async (id: string) => {
    const ws = await socket(id);
    await message(ws, { name: id, token: crypto.randomUUID(), type: "join" });

    return ws;
  };

  return {
    alarm: fake.alarm,
    clearAlarm: fake.fireAlarm,
    ctx,
    join,
    message,
    remove: async (ws: TestSocket) => {
      ctx.connections.delete(ws.id);
      ws.readyState = WebSocket.CLOSED;
      await room.onClose(asConnection(ws));
    },
    room: () => room,
    socket,
    wake: async () => {
      room = await wake();
      await room.onStart();
    },
  };
};

const UPGRADE = { Upgrade: "websocket" };

const upgrade = (
  headers: Record<string, string>,
  query = `_pk=mine&${PROTOCOL_QUERY_PARAM}=${PROTOCOL_VERSION}&extra=1`
) =>
  new Request(`https://flip7.test/parties/game-room/ABCDE?${query}`, {
    headers,
  });

describe(GameRoom, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("answers upgrades only for a Room that exists, with a connection ID the server picks", async () => {
    const { ctx, room } = await harness();

    const missing = await room().fetch(upgrade(UPGRADE));
    await room().create("ABCDE");
    const plain = await room().fetch(upgrade({}));
    await room().fetch(upgrade(UPGRADE));

    expect([missing.status, plain.status]).toStrictEqual([404, 426]);
    expect(ctx.upgrades).toHaveLength(1);
    const url = new URL(ctx.upgrades[0]?.url ?? "");
    expect([...url.searchParams.keys()]).toStrictEqual([
      "_pk",
      PROTOCOL_QUERY_PARAM,
    ]);
    expect(url.searchParams.get("_pk")).not.toBe("mine");
  });

  it.each([String(PROTOCOL_VERSION + 1), `${PROTOCOL_VERSION}e0`])(
    "closes protocol %s during fetch via WebSocketPair",
    async (protocol) => {
      const closed: { code: number; reason: string }[] = [];
      let accepted = 0;

      vi.stubGlobal(
        "WebSocketPair",
        class FakePair {
          0 = { kind: "client" };
          1 = {
            accept: () => {
              accepted += 1;
            },
            close: (code: number, reason: string) => {
              closed.push({ code, reason });
            },
          };
        }
      );
      vi.stubGlobal(
        "Response",
        class FakeResponse {
          status: number;
          webSocket?: unknown;

          constructor(
            _body: BodyInit | null,
            init?: { status?: number; webSocket?: unknown }
          ) {
            this.status = init?.status ?? 200;
            this.webSocket = init?.webSocket;
          }
        }
      );

      const { ctx, room } = await harness();
      await room().create("ABCDE");

      const response = await room().fetch(
        upgrade(UPGRADE, `${PROTOCOL_QUERY_PARAM}=${protocol}`)
      );

      expect({
        accepted,
        closed,
        status: response.status,
        upgrades: ctx.upgrades.length,
      }).toStrictEqual({
        accepted: 1,
        closed: [
          { code: RELOAD_REQUIRED_CLOSE_CODE, reason: "Reload required" },
        ],
        status: 101,
        upgrades: 0,
      });
    }
  );

  it("carries connections, messages and closes through to the Room", async () => {
    const { join, message, remove, room, socket } = await harness();
    await room().create("ABCDE");
    const visitor = await socket("Visitor");
    const host = await join("Host");
    const guest = await join("Guest");

    await message(guest, { text: "Hello", type: "chat" });
    await remove(host);

    expect(visitor.frames.map(({ type }) => type)).toStrictEqual([
      "preview",
      "preview",
      "preview",
      "preview",
      "preview",
    ]);
    expect(host.state).toStrictEqual({ retired: true });
    expect(guest.latestState()?.players).toMatchObject([
      { connected: false, name: "Host" },
      { connected: true, name: "Guest" },
    ]);
  });

  it("rejoins an existing player using only the upgrade token", async () => {
    const { ctx, message, remove, room, socket } = await harness();
    await room().create("ABCDE");
    const token = crypto.randomUUID();
    const first = await socket("first");
    await message(first, { name: "Ana", token, type: "join" });
    const welcome = first.frames.find(({ type }) => type === "welcome");
    await remove(first);

    await room().fetch(
      upgrade({
        ...UPGRADE,
        "Sec-WebSocket-Protocol": `${ROOM_SUBPROTOCOL}, ${REJOIN_SUBPROTOCOL_PREFIX}${token}`,
      })
    );
    const [request] = ctx.upgrades;

    if (!request) {
      throw new Error("Expected the upgrade to reach PartyServer.");
    }

    const id = new URL(request.url).searchParams.get("_pk");

    if (id === null) {
      throw new Error("Expected a server-generated connection ID.");
    }

    const returning = new TestSocket(id);
    ctx.connections.set(id, returning);
    await room().onConnect(asConnection(returning), { request });

    expect(welcome?.type).toBe("welcome");
    expect(returning.frames[0]).toStrictEqual(welcome);
    expect(returning.latestState()?.players).toMatchObject([
      { connected: true, name: "Ana" },
    ]);
  });

  it("closes a connection that errors and one whose admission can't be written", async () => {
    const { join, message, room, socket } = await harness();
    await room().create("ABCDE");
    const host = await join("Host");
    const visitor = await socket("Visitor");
    visitor.failSetState = true;

    await message(visitor, {
      name: "Visitor",
      token: crypto.randomUUID(),
      type: "join",
    });
    await room().onError(asConnection(host));

    expect([host.closes, visitor.closes]).toStrictEqual([[1011], [1011]]);
  });

  it("keeps a connection retired after hibernation when its attachment and close fail", async () => {
    const { join, message, remove, room, wake } = await harness();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await room().create("ABCDE");
    const host = await join("Host");
    const guest = await join("Guest");
    host.failSetState = true;
    host.failClose = true;

    await room().onError(asConnection(host));
    const afterError = guest.frames.length;
    const hostFrames = host.frames.length;
    await wake();
    await message(guest, { text: "Still here", type: "chat" });

    expect(guest.latestState()?.players[0]?.connected).toBeFalsy();
    expect(guest.frames.slice(afterError)).toHaveLength(1);
    expect(host.frames).toHaveLength(hostFrames);
    await remove(host);
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ event: "socket_retire_failed" })
    );
  });

  it("serializes each broadcast once for every connection", async () => {
    const { join, message, room, socket } = await harness();
    await room().create("ABCDE");
    const host = await join("Host");
    await join("Guest");
    await socket("Visitor");
    const stringify = vi.spyOn(JSON, "stringify");

    await message(host, { text: "Hello", type: "chat" });

    const frames = stringify.mock.results.map(
      ({ value }) => parseServerMessage(String(value))?.type
    );

    expect(frames.filter((type) => type === "state")).toHaveLength(1);
  });

  it("refreshes the stored alarm before the Room's alarm runs", async () => {
    const { alarm, clearAlarm, join, room } = await harness();
    await room().create("ABCDE");
    await join("Host");
    const scheduled = alarm();
    clearAlarm();

    await room().onAlarm();

    expect(scheduled).toBeTypeOf("number");
    expect(alarm()).toBe(scheduled);
  });

  it("keeps Seats from socket attachments when it wakes from hibernation", async () => {
    const { join, message, room, wake } = await harness();
    await room().create("ABCDE");
    const host = await join("Host");

    await wake();
    await message(host, { text: "Still seated", type: "chat" });

    expect(host.latestState()?.players[0]?.connected).toBeTruthy();
    expect(host.frames.at(-1)).toMatchObject({
      lists: { log: { entries: [{ text: "Still seated" }] } },
    });
  });

  it("closes connections with a missing or mismatched protocol query param using 4004", async () => {
    const { room, socket } = await harness();
    await room().create("ABCDE");

    const missing = await socket("NoProtocol", null);
    const mismatched = await socket("OldProtocol", PROTOCOL_VERSION + 1);

    expect(missing.closes).toStrictEqual([RELOAD_REQUIRED_CLOSE_CODE]);
    expect(mismatched.closes).toStrictEqual([RELOAD_REQUIRED_CLOSE_CODE]);
  });

  it("retires a hibernated Seat on an old protocol before processing messages", async () => {
    const { join, message, room, wake } = await harness();
    await room().create("ABCDE");
    const host = await join("Host");
    const guest = await join("Guest");
    const { state } = guest;

    if (!state || !("admission" in state)) {
      throw new Error("Expected an admitted guest");
    }

    guest.setState({ ...state, protocol: PROTOCOL_VERSION + 1 });
    const frameCount = guest.frames.length;

    await wake();
    await message(guest, { text: "Stale message", type: "chat" });
    await message(host, { text: "Still here", type: "chat" });

    expect(guest.closes).toStrictEqual([RELOAD_REQUIRED_CLOSE_CODE]);
    expect(guest.frames).toHaveLength(frameCount);
    expect(host.latestState()?.players).toStrictEqual([
      expect.objectContaining({ connected: true, name: "Host" }),
      expect.objectContaining({ connected: false, name: "Guest" }),
    ]);
    expect(host.frames.at(-1)).toMatchObject({
      lists: { log: { entries: [{ text: "Still here" }] } },
    });
  });
});
