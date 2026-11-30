import type { ServerMessage } from "../game/protocol";
import { createRoom } from "../game/room";
import type { RoomConnections, RoomDeps, RoomStore } from "../game/room";
import type { Admission, StoredRoom } from "../game/stored-room";

const storageFailure = new Error("Storage unavailable");

/**
 * Room storage in memory. `fail` makes the next save or clear throw without
 * changing anything, as a failed Durable Object write would.
 */
export const memoryStore = () => {
  let record: StoredRoom | null = null;
  let alarm: number | null = null;
  let failure: "save" | "clear" | null = null;
  let saveHook: (() => void) | null = null;

  const write = async (kind: "save" | "clear", run: () => void) => {
    await Promise.resolve();

    if (kind === "save" && saveHook) {
      const hook = saveHook;
      saveHook = null;
      hook();
    }

    if (failure === kind) {
      failure = null;
      throw storageFailure;
    }

    run();
  };

  const store: RoomStore = {
    clear: async () => {
      await write("clear", () => {
        record = null;
        alarm = null;
      });
    },
    load: async () => await Promise.resolve(structuredClone(record)),
    save: async (room, alarmAt) => {
      await write("save", () => {
        record = structuredClone(room);
        alarm = alarmAt;
      });
    },
  };

  return {
    alarm: () => alarm,
    edit: (change: (room: StoredRoom) => void) => {
      if (!record) {
        throw new Error("No saved Room to edit");
      }

      change(record);
    },
    fail: (kind: "save" | "clear") => {
      failure = kind;
    },
    onNextSave: (run: () => void) => {
      saveHook = run;
    },
    record: () => structuredClone(record),
    store,
    storageFailure,
  };
};

/** What a connection received, in order: messages and its close. */
export type Delivery = ServerMessage | { close: number; reason: string };

export interface MemorySocket {
  id: string;
  /** Hibernation keeps this, like a socket attachment. */
  attachment: Admission | "retired" | null;
  open: boolean;
  /** False once the platform has dropped the socket from its listing. */
  listed: boolean;
  lastPing: Date | null;
  deliveries: Delivery[];
  failSend: boolean;
  failClose: boolean;
  /** Fails admission writes and the retire mark, like a failing attachment. */
  failAttach: boolean;
}

export const isMessage = (delivery: Delivery): delivery is ServerMessage =>
  "type" in delivery;

/** Every message a connection received. */
export const framesOf = (socket: MemorySocket) =>
  socket.deliveries.filter(isMessage);

/** The close codes a connection received. */
export const closesOf = (socket: MemorySocket) =>
  socket.deliveries.flatMap((delivery) =>
    isMessage(delivery) ? [] : [delivery.close]
  );

/**
 * Connections in memory. A socket keeps its attachment across a Room restart,
 * as a hibernated WebSocket does.
 */
export const memoryConnections = () => {
  const sockets = new Map<string, MemorySocket>();

  const adapter = () => {
    const retired = new WeakSet<MemorySocket>();

    const isRetired = (socket: MemorySocket) =>
      retired.has(socket) || socket.attachment === "retired";

    return {
      admit: (id, admission) => {
        const socket = sockets.get(id);

        if (socket?.listed !== true || isRetired(socket)) {
          return "gone";
        }

        if (socket.failAttach) {
          throw new Error("Attachment failed");
        }

        socket.attachment = admission;

        return "admitted";
      },
      close: (id, code, reason) => {
        const socket = sockets.get(id);

        if (!socket || socket.failClose) {
          return;
        }

        socket.open = false;
        socket.deliveries.push({ close: code, reason });
      },
      open: () =>
        [...sockets.values()].flatMap((socket) =>
          socket.open && socket.listed
            ? [
                {
                  admission:
                    socket.attachment === "retired" ? null : socket.attachment,
                  id: socket.id,
                  lastPing: socket.lastPing,
                  retired: isRetired(socket),
                },
              ]
            : []
        ),
      retire: (id) => {
        const socket = sockets.get(id);

        if (!socket || isRetired(socket)) {
          return null;
        }

        const held = socket.attachment === "retired" ? null : socket.attachment;

        retired.add(socket);

        if (!socket.failAttach) {
          socket.attachment = "retired";
        }

        return held;
      },
      send: (id, message) => {
        const socket = sockets.get(id);

        if (socket?.open !== true || !socket.listed || isRetired(socket)) {
          return;
        }

        if (socket.failSend) {
          throw new Error("Send failed");
        }

        socket.deliveries.push(structuredClone(message));
      },
    } satisfies RoomConnections;
  };

  return {
    adapter,
    all: () => [...sockets.values()],
    connections: adapter(),
    open: (id: string) => {
      const socket: MemorySocket = {
        attachment: null,
        deliveries: [],
        failAttach: false,
        failClose: false,
        failSend: false,
        id,
        lastPing: null,
        listed: true,
        open: true,
      };

      sockets.set(id, socket);

      return socket;
    },
    drop: (id: string) => {
      const socket = sockets.get(id);

      if (socket) {
        socket.open = false;
        socket.listed = false;
      }
    },
    vanish: (id: string) => {
      const socket = sockets.get(id);

      if (socket) {
        socket.listed = false;
      }
    },
    ping: (id: string, at: number) => {
      const socket = sockets.get(id);

      if (socket) {
        socket.lastPing = new Date(at);
      }
    },
    socket: (id: string) => {
      const socket = sockets.get(id);

      if (!socket) {
        throw new Error(`No socket ${id}`);
      }

      return socket;
    },
  };
};

/**
 * A Room wired to memory storage and memory connections, with `restart` to
 * build a fresh Room over the same adapters as after hibernation.
 */
export const memoryRoom = (deps: RoomDeps) => {
  const store = memoryStore();
  const net = memoryConnections();

  const build = () =>
    createRoom({ connections: net.adapter(), deps, store: store.store });

  let room = build();

  return {
    net,
    restart: async () => {
      room = build();
      await room.load();
      await room.start();

      return room;
    },
    room: () => room,
    store,
  };
};
