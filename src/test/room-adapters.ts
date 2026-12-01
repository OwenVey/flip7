import type { ServerMessage } from "../game/protocol";
import { createRoom } from "../game/room";
import type { RoomConnections, RoomDeps, RoomStore } from "../game/room";
import type { Admission, StoredRoom } from "../game/stored-room";

const storageFailure = new Error("Storage unavailable");

const memoryStore = () => {
  let record: StoredRoom | null = null;
  let alarm: number | null = null;
  let failure: "save" | "clear" | null = null;
  let saveHook: (() => void) | null = null;
  let hold: { started: () => void; released: Promise<undefined> } | null = null;

  const write = async (kind: "save" | "clear", run: () => void) => {
    await Promise.resolve();

    if (hold) {
      hold.started();
      await hold.released;
    }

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
    load: async () => {
      const saved = await Promise.resolve(structuredClone(record));

      return saved ? { kind: "loaded", room: saved } : { kind: "missing" };
    },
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
    holdWrites: () => {
      const started = Promise.withResolvers<undefined>();
      const released = Promise.withResolvers<undefined>();

      hold = {
        released: released.promise,
        started: () => {
          started.resolve(undefined);
        },
      };

      return {
        started: started.promise,
        release: () => {
          hold = null;
          released.resolve(undefined);
        },
      };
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
  /** When the Room accepted the socket; hibernation keeps this too. */
  connectedAt: number;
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

export const memoryConnections = () => {
  const sockets = new Map<string, MemorySocket>();

  const retirementFallbacks = new WeakSet<MemorySocket>();

  const isRetired = (socket: MemorySocket) =>
    retirementFallbacks.has(socket) || socket.attachment === "retired";

  const adapter = () =>
    ({
      admit: (id, admission) => {
        const socket = sockets.get(id);

        if (socket?.open !== true || !socket.listed || isRetired(socket)) {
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
                  connectedAt: socket.connectedAt,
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

        if (socket.failAttach) {
          retirementFallbacks.add(socket);
        } else {
          socket.attachment = "retired";
        }

        return held;
      },
      sender: (id) => {
        const socket = sockets.get(id);

        return socket?.open === true &&
          socket.listed &&
          !isRetired(socket) &&
          socket.attachment !== "retired"
          ? { admission: socket.attachment }
          : null;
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
    }) satisfies RoomConnections;

  return {
    adapter,
    all: () => [...sockets.values()],
    open: (id: string, connectedAt: number) => {
      const socket: MemorySocket = {
        attachment: null,
        connectedAt,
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
