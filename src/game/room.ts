import { parseClientMessage } from "./client-message";
import type { ClientMessage } from "./client-message";
import { findPlayer } from "./engine";
import {
  PROTOCOL_VERSION,
  RELOAD_REQUIRED_CLOSE_CODE,
  ROOM_MISSING_CLOSE_CODE,
  ROOM_UPDATING_CLOSE_CODE,
} from "./protocol";
import type { PreviewMessage, ServerMessage } from "./protocol";
import { JOIN_FIRST, planRoom } from "./room-plan";
import type {
  OpenConnection,
  PlanDeps,
  RoomOutcome,
  RoomPassing,
  Seats,
} from "./room-plan";
import { createRoomRequestLimits } from "./room-request-limits";
import { isSeat, newStoredRoom } from "./stored-room";
import type { Admission, StoredRoom } from "./stored-room";

/** What `RoomStore.load` found in storage. */
export type LoadRoomResult =
  | { kind: "loaded"; room: StoredRoom }
  | { kind: "missing" }
  | { expireAt: number; format: number; kind: "unsupported" };

/** Where the Room keeps its record and alarm between messages. */
export interface RoomStore {
  /** Loads the saved Room, reports missing, or preserves an unsupported format. */
  load: () => Promise<LoadRoomResult>;
  /** Saves the Room and sets the alarm for `alarmAt`, together. */
  save: (room: StoredRoom, alarmAt: number) => Promise<void>;
  /** Deletes the Room and its alarm. */
  clear: () => Promise<void>;
}

/** An OPEN connection as the Room's connections list it. */
export interface ListedConnection extends OpenConnection {
  /** Retired connections are on their way out: the Room no longer seats, sends to or counts them. */
  retired: boolean;
}

/** The Room's reach into its connections. */
export interface RoomConnections {
  /** The sender's admission, or null for a closed, missing or retired connection. */
  sender: (id: string) => { admission: Admission | null } | null;
  /** Every OPEN connection, retired or not. */
  open: () => Iterable<ListedConnection>;
  /** Writes a connection's admission. Throws when the write fails; "gone" when the connection is. */
  admit: (id: string, admission: Admission | null) => "admitted" | "gone";
  /** Marks a connection retired, across hibernation, and returns the admission it held. Idempotent. */
  retire: (id: string) => Admission | null;
  /** Sends to an open, unretired connection and does nothing otherwise. Throws when the send fails. */
  send: (id: string, message: ServerMessage) => void;
  /** Closes a connection. Never throws. */
  close: (id: string, code: number, reason: string) => void;
}

export interface RoomDeps extends PlanDeps {
  /** Records a failure the Room recovered from. */
  report: (event: string, detail: string) => void;
}

/** A message from a connection: text, or a binary frame the Room ignores. */
export type RoomFrame = string | ArrayBuffer | ArrayBufferView;

interface RoomPorts {
  store: RoomStore;
  connections: RoomConnections;
  deps: RoomDeps;
}

const CONNECTION_FAILED = 1011;
const TOO_MANY_REQUESTS = 1013;

const NOTICES = {
  chat: "You're sending messages too quickly. Try again in a moment.",
  react: "You're reacting too quickly. Try again in a moment.",
};

const stageSeats = (open: OpenConnection[]) => {
  const changes = new Map<string, Admission | null>();

  const seats: Seats = {
    assign: (id, admission) => {
      changes.set(id, admission);
    },
    connections: () =>
      open.map((connection) => ({
        ...connection,
        admission: changes.has(connection.id)
          ? (changes.get(connection.id) ?? null)
          : connection.admission,
      })),
  };

  return { changes, seats };
};

type Plan = (room: ReturnType<typeof planRoom>) => RoomOutcome | RoomPassing;

/**
 * One Room: its game, Seats, Spectators and clocks, behind the storage and
 * connections it is given. Each call runs one step in a fixed order: plan on a
 * draft, save or clear, commit Seat changes, deliver, then close everything
 * when the Room expires. A failed save leaves the Room and its Seats as they
 * were. Connections that leave are queued as departures and settled after the
 * step that noticed them.
 */
export const createRoom = ({ connections, deps, store }: RoomPorts) => {
  let stored: StoredRoom | null = null;
  let unsupported: { expireAt: number; format: number } | null = null;
  const departures: Admission[] = [];
  const limits = createRoomRequestLimits();

  const listOpen = () => {
    const open: OpenConnection[] = [];

    for (const { admission, id, lastPing, retired } of connections.open()) {
      if (!retired) {
        open.push({ admission, id, lastPing });
      }
    }

    return open;
  };

  const depart = (admission: Admission | null) => {
    if (admission && stored) {
      departures.push(admission);
    }
  };

  const retire = (id: string) => {
    limits.disconnect(id);
    depart(connections.retire(id));
  };

  const close = (id: string, code: number, reason: string) => {
    retire(id);
    connections.close(id, code, reason);
  };

  const send = (id: string, message: ServerMessage) => {
    try {
      connections.send(id, message);
    } catch (error) {
      deps.report("send_failed", String(error));
      close(id, CONNECTION_FAILED, "Send failed");
    }
  };

  const closeAll = (code = ROOM_MISSING_CLOSE_CODE, reason = "Room closed") => {
    for (const { id } of connections.open()) {
      close(id, code, reason);
    }
  };

  const commitSeats = (changes: ReadonlyMap<string, Admission | null>) => {
    for (const [id, admission] of changes) {
      try {
        if (connections.admit(id, admission) === "gone") {
          depart(admission);
        }
      } catch (error) {
        deps.report("admission_failed", String(error));
        close(id, CONNECTION_FAILED, "Connection failed");
        depart(admission);
      }
    }
  };

  const broadcastTo = (
    seats: Seats,
    message: ServerMessage,
    preview: PreviewMessage
  ) => {
    for (const { admission, id } of seats.connections()) {
      send(id, admission ? message : preview);
    }
  };

  const relayTo = (
    seats: Seats,
    message: ServerMessage,
    except: readonly string[]
  ) => {
    const skipped = new Set(except);

    for (const { admission, id } of seats.connections()) {
      if (admission && !skipped.has(id)) {
        send(id, message);
      }
    }
  };

  const deliver = (
    result: RoomOutcome | RoomPassing,
    seats: Seats,
    sender: string | undefined
  ) => {
    const expired = result.save && result.expired;

    for (const effect of result.effects) {
      switch (effect.type) {
        case "reply": {
          if (sender !== undefined) {
            send(sender, effect.message);
          }

          break;
        }

        case "broadcast": {
          if (!expired) {
            broadcastTo(seats, effect.message, effect.preview);
          }

          break;
        }

        case "relay": {
          relayTo(seats, effect.message, effect.except);
          break;
        }

        case "close": {
          close(effect.connectionId, effect.code, effect.reason);
          break;
        }

        default: {
          effect satisfies never;
        }
      }
    }
  };

  const apply = async (
    plan: Plan,
    {
      from = stored,
      sender,
    }: { from?: StoredRoom | null; sender?: string } = {}
  ) => {
    if (!from) {
      return;
    }

    const draft = structuredClone(from);
    const { changes, seats } = stageSeats(listOpen());
    const result = plan(planRoom(draft, seats, deps));

    if (result.save) {
      if (result.expired) {
        await store.clear();
        stored = null;
      } else {
        await store.save(draft, result.alarmAt);
        stored = draft;
      }
    }

    commitSeats(changes);
    deliver(result, seats, sender);

    if (result.save && result.expired) {
      closeAll();
    }
  };

  const flush = async () => {
    while (departures.length > 0) {
      const pending = [...departures];
      // oxlint-disable-next-line eslint/no-await-in-loop, react-doctor/async-await-in-loop -- A presence broadcast can retire more connections. Commit each batch before processing the next.
      await apply((room) => room.disconnect(pending));
      departures.splice(0, pending.length);
    }
  };

  const tryFlush = async () => {
    try {
      await flush();
    } catch (error) {
      deps.report("departures_flush_failed", String(error));
    }
  };

  const reject = (id: string, message: ClientMessage, notice: string) => {
    send(
      id,
      message.type === "react" && message.requestId !== undefined
        ? { message: notice, requestId: message.requestId, type: "rejected" }
        : { message: notice, type: "error" }
    );
  };

  const limited = (
    id: string,
    admission: Admission | null,
    message: ClientMessage,
    player: ReturnType<typeof findPlayer>
  ) => {
    const exceeded = limits.exceeded(
      message.type,
      id,
      admission !== null,
      player,
      deps.now()
    );

    if (exceeded === "sync") {
      close(id, TOO_MANY_REQUESTS, "Too many room updates requested");

      return true;
    }

    if (exceeded) {
      reject(id, message, NOTICES[exceeded]);

      return true;
    }

    return false;
  };

  const receive = async (id: string, frame: RoomFrame) => {
    await tryFlush();

    if (!stored || ArrayBuffer.isView(frame) || frame instanceof ArrayBuffer) {
      return;
    }

    const connection = connections.sender(id);

    if (!connection) {
      return;
    }

    try {
      const message = parseClientMessage(frame);

      if (!message) {
        send(id, { message: "That message wasn't understood.", type: "error" });

        return;
      }

      const { admission } = connection;

      const player = isSeat(admission)
        ? findPlayer(stored.game, admission.playerId)
        : undefined;

      if (!player && (message.type === "chat" || message.type === "react")) {
        reject(id, message, JOIN_FIRST);

        return;
      }

      if (limited(id, admission, message, player)) {
        return;
      }

      try {
        await apply((room) => room.receive(id, message), { sender: id });
      } catch (error) {
        deps.report("room_message_failed", String(error));

        // WARNING: Only a request ID can settle a Pending move safely. An error reply to join makes the browser forget its token.
        if ("requestId" in message && message.requestId !== undefined) {
          send(id, {
            message: "That move couldn't be saved. Try again.",
            requestId: message.requestId,
            type: "rejected",
          });
        }
      }
    } finally {
      await tryFlush();
    }
  };

  return {
    alarm: async () => {
      if (unsupported) {
        if (deps.now() >= unsupported.expireAt) {
          const { format } = unsupported;

          await store.clear();
          console.warn({
            event: "stored_room_expired_unsupported",
            format,
          });
          unsupported = null;
          closeAll();
        } else {
          const reloaded = await store.load();

          if (reloaded.kind === "loaded") {
            stored = reloaded.room;
            unsupported = null;
          } else if (reloaded.kind === "unsupported") {
            stored = null;
            unsupported = {
              expireAt: reloaded.expireAt,
              format: reloaded.format,
            };
          } else {
            stored = null;
            unsupported = null;
            closeAll();
          }
        }

        return;
      }

      await flush();
      await apply((room) => room.alarm());
      await flush();
    },

    closed: async (id: string) => {
      retire(id);
      await flush();
    },

    connect: (
      id: string,
      protocolVersion: number | null = PROTOCOL_VERSION
    ) => {
      if (unsupported) {
        close(id, ROOM_UPDATING_CLOSE_CODE, "Room updating");

        return;
      }

      if (!stored) {
        close(id, ROOM_MISSING_CLOSE_CODE, "Room closed");

        return;
      }

      if (protocolVersion !== PROTOCOL_VERSION) {
        close(id, RELOAD_REQUIRED_CLOSE_CODE, "Reload required");

        return;
      }

      const { seats } = stageSeats(listOpen());
      send(id, planRoom(stored, seats, deps).viewFor(id));
    },

    create: async (code: string) => {
      if (stored || unsupported) {
        return false;
      }

      await apply((room) => room.reconcile(), {
        from: newStoredRoom(code, deps.now()),
      });

      return true;
    },

    errored: async (id: string) => {
      close(id, CONNECTION_FAILED, "Connection failed");
      await flush();
    },

    exists: () => stored !== null || unsupported !== null,

    load: async () => {
      const loaded = await store.load();

      if (loaded.kind === "loaded") {
        stored = loaded.room;
        unsupported = null;
      } else if (loaded.kind === "unsupported") {
        stored = null;
        unsupported = { expireAt: loaded.expireAt, format: loaded.format };
        closeAll(ROOM_UPDATING_CLOSE_CODE, "Room updating");
      } else {
        stored = null;
        unsupported = null;
        closeAll();
      }
    },

    receive,

    start: async () => {
      if (!stored) {
        return;
      }

      await apply((room) => room.reconcile());
      await flush();
    },
  };
};
