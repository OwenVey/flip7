import { isSequencedCommandType } from "../game/client-message";
import type { ClientMessage } from "../game/client-message";
import { PROTOCOL_VERSION } from "../game/protocol";
import type { ServerMessage } from "../game/protocol";
import type { RoomDeps } from "../game/room";
import type { StoredRoom } from "../game/stored-room";
import { isMessage, memoryRoom } from "./room-adapters";
import type { Delivery } from "./room-adapters";

export const START = 1_000_000;
export const random = () => 0.5;

let tokens = 0;

/** A new rejoin token, as a browser makes before its first join. */
export const newToken = () => {
  tokens += 1;

  return `00000000-0000-4000-8000-${String(tokens).padStart(12, "0")}`;
};

export type Traffic = Record<string, Delivery[]>;

/** A client message whose Move sequence, when left out, is the table's current one. */
export type HarnessMessage = ClientMessage extends infer M
  ? M extends { moveSeq: number }
    ? Omit<M, "moveSeq"> & { moveSeq?: number }
    : M
  : never;

export const harness = async ({ create = true } = {}) => {
  let clock = START;
  let ids = 0;
  const reports: string[] = [];

  const deps: RoomDeps = {
    newId: () => {
      ids += 1;

      return `id-${ids}`;
    },
    now: () => clock,
    random,
    report: (event) => {
      reports.push(event);
    },
  };

  const { net, restart: restartRoom, room, store } = memoryRoom(deps);
  await room().load();

  if (create) {
    await room().create("ABCDE");
  }

  const traffic = async (run: () => Promise<void> | void) => {
    const before = new Map(
      net.all().map((socket) => [socket.id, socket.deliveries.length])
    );

    await run();

    const seen: Traffic = {};

    for (const socket of net.all()) {
      const fresh = socket.deliveries.slice(before.get(socket.id) ?? 0);

      if (fresh.length > 0) {
        seen[socket.id] = fresh;
      }
    }

    return seen;
  };

  const connect = (id: string) => {
    const socket = net.open(id, clock);
    void room().connect(id, PROTOCOL_VERSION);

    return socket;
  };

  const connectSettled = async (id: string) => {
    const socket = net.open(id, clock);
    await room().connect(id, PROTOCOL_VERSION);

    return socket;
  };

  const send = async (id: string, message: HarnessMessage) => {
    const moveSeq = store.record()?.game.moveSeq ?? 0;

    const sent =
      "moveSeq" in message || !isSequencedCommandType(message.type)
        ? message
        : { ...message, moveSeq };

    return await traffic(async () => {
      await room().receive(id, JSON.stringify(sent));
    });
  };

  const join = async (
    id: string,
    name: string,
    token: string = newToken(),
    avatar?: number
  ) => {
    if (!net.all().some((socket) => socket.id === id)) {
      connect(id);
    }

    const seen = await send(id, { avatar, name, token, type: "join" });

    return { ...welcomeIn(seen[id] ?? []), token };
  };

  const restart = async () =>
    await traffic(async () => {
      await restartRoom();
    });

  const stored = () => {
    const record = store.record();

    if (!record) {
      throw new Error("Expected a saved Room");
    }

    return record;
  };

  return {
    admission: (id: string) => net.socket(id).attachment,
    advance: (ms: number) => {
      clock += ms;
    },
    alarm: async () =>
      await traffic(async () => {
        await room().alarm();
      }),
    closed: async (id: string) => {
      net.drop(id);

      return await traffic(async () => {
        await room().closed(id);
      });
    },
    connect,
    connectSettled,
    edit: async (change: (saved: StoredRoom) => void) => {
      store.edit(change);

      return await restart();
    },
    exists: () => room().exists(),
    join,
    net,
    now: () => clock,
    ping: (id: string) => {
      net.ping(id, clock);
    },
    reports,
    restart,
    room,
    send,
    socket: (id: string) => net.socket(id),
    store,
    stored,
    traffic,
  };
};

export type Harness = Awaited<ReturnType<typeof harness>>;

export const messagesIn = (deliveries: Delivery[]) =>
  deliveries.filter(isMessage);

export const welcomeIn = (deliveries: Delivery[]) => {
  const welcome = messagesIn(deliveries).find(
    (message): message is Extract<ServerMessage, { type: "welcome" }> =>
      message.type === "welcome"
  );

  if (!welcome) {
    throw new Error("Expected a welcome");
  }

  return welcome;
};
