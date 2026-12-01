import { parseClientMessage } from "./client-message";
import type { ClientMessage } from "./client-message";
import { findPlayer } from "./engine";
import { carryLogSizes } from "./game-log";
import {
  PROTOCOL_VERSION,
  RELOAD_REQUIRED_CLOSE_CODE,
  ROOM_BUSY_CLOSE_CODE,
  ROOM_MISSING_CLOSE_CODE,
  ROOM_UPDATING_CLOSE_CODE,
} from "./protocol";
import type { PreviewMessage, ServerMessage } from "./protocol";
import { MAX_VISITORS, roomForConnection } from "./room-capacity";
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
import { visitorDeadline } from "./timers";

/** What `RoomStore.load` found in storage. */
export type LoadRoomResult =
  | { kind: "loaded"; room: StoredRoom }
  | { kind: "missing" }
  | { kind: "unsupported" };

/** Where the Room keeps its record and alarm between messages. */
export interface RoomStore {
  /** Loads the saved Room, reports missing, or preserves an unsupported format until it expires at `now`. */
  load: (now: number) => Promise<LoadRoomResult>;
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

/**
 * What the Room needs from its host. The ports may suspend only in `store`;
 * `connections` and `deps` answer synchronously. The Room orders its own
 * operations (see `createRoom`), so an adapter may deliver the next event while
 * a save is still in flight.
 */
interface RoomPorts {
  store: RoomStore;
  connections: RoomConnections;
  deps: RoomDeps;
}

const CONNECTION_FAILED = 1011;
const TOO_MANY_REQUESTS = 1013;
const ROOM_BUSY = { code: ROOM_BUSY_CLOSE_CODE, reason: "Room busy" } as const;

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

const createOperationQueue = () => {
  let tail: Promise<unknown> = Promise.resolve();

  return async <T>(operation: () => Promise<T>) => {
    const result = tail.then(operation);
    tail = result.catch(() => null);

    return await result;
  };
};

/**
 * One Room: its game, Seats, Spectators and clocks, behind the storage and
 * connections it is given. Each call runs one step in a fixed order: plan on a
 * draft, save or clear, commit Seat changes, deliver, then close everything
 * when the Room expires. A failed save leaves the Room and its Seats as they
 * were. Connections that leave are queued as departures and settled after the
 * step that noticed them.
 *
 * Ordering: every async method (`load`, `create`, `start`, `receive`,
 * `alarm`, `closed`, `errored`) is one operation, and operations run one at a
 * time in call order, each through its saves, Seat commits, deliveries and the
 * departures it settles. Every step plans from the state the previous one
 * committed, whether or not the host lets events in while `store` is
 * suspended. A rejected operation doesn't hold up the next. The synchronous
 * methods (`rejectConnect`, `enforceProtocol`, `exists`) read the last
 * committed state without waiting. `connect` does too: it accepts or turns
 * away the connection and sends its view at once, then queues one operation
 * that sets the alarm for the new Visitor's deadline when the saved alarm is
 * later. Inside an operation, call the
 * internal steps directly, never a queued method, or the operation waits on
 * itself.
 */
export const createRoom = ({ connections, deps, store }: RoomPorts) => {
  let stored: StoredRoom | null = null;
  let unsupported = false;
  let savedAlarmAt: number | null = null;
  const departures: Admission[] = [];
  const rejoining = new Set<string>();
  const limits = createRoomRequestLimits();
  const serialize = createOperationQueue();

  const listOpen = () => {
    const open: OpenConnection[] = [];

    for (const { retired, ...connection } of connections.open()) {
      if (!retired) {
        open.push(connection);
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
    rejoining.delete(id);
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

  const adopt = (loaded: LoadRoomResult) => {
    stored = loaded.kind === "loaded" ? loaded.room : null;
    unsupported = loaded.kind === "unsupported";

    if (unsupported) {
      closeAll(ROOM_UPDATING_CLOSE_CODE, "Room updating");
    } else if (!stored) {
      closeAll();
    }
  };

  const commitSeats = (
    changes: ReadonlyMap<string, Admission | null>,
    closing: ReadonlySet<string>
  ) => {
    for (const [id, admission] of changes) {
      try {
        if (
          admission === null &&
          !closing.has(id) &&
          connections.sender(id)?.admission &&
          listOpen().filter((connection) => connection.admission === null)
            .length >= MAX_VISITORS
        ) {
          close(id, ROOM_BUSY.code, ROOM_BUSY.reason);

          continue;
        }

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
    carryLogSizes(from.game, draft.game);
    const { changes, seats } = stageSeats(listOpen());
    const result = plan(planRoom(draft, seats, deps));

    if (result.save) {
      if (result.expired) {
        await store.clear();
        stored = null;
        savedAlarmAt = null;
      } else {
        await store.save(draft, result.alarmAt);
        stored = draft;
        savedAlarmAt = result.alarmAt;
      }
    }

    const closing = new Set(
      result.effects.flatMap((effect) =>
        effect.type === "close" ? [effect.connectionId] : []
      )
    );

    commitSeats(changes, closing);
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
        ? {
            message: notice,
            requestId: message.requestId,
            stale: false,
            type: "rejected",
          }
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

  const receiveFrame = async (id: string, frame: RoomFrame) => {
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
            stale: false,
            type: "rejected",
          });
        }
      }
    } finally {
      await tryFlush();
    }
  };

  const refuse = (protocolVersion: number | null) => {
    if (unsupported) {
      return { code: ROOM_UPDATING_CLOSE_CODE, reason: "Room updating" };
    }

    if (!stored) {
      return { code: ROOM_MISSING_CLOSE_CODE, reason: "Room closed" };
    }

    if (protocolVersion !== PROTOCOL_VERSION) {
      return { code: RELOAD_REQUIRED_CLOSE_CODE, reason: "Reload required" };
    }

    return null;
  };

  const rejectConnect = (protocolVersion: number | null) =>
    refuse(protocolVersion) ??
    (roomForConnection(listOpen(), rejoining).kind === "full"
      ? ROOM_BUSY
      : null);

  const hasToken = (token: string | null): token is string =>
    token !== null &&
    stored !== null &&
    Object.values(stored.tokens).includes(token);

  const alarmCovers = (deadline: number) =>
    savedAlarmAt !== null &&
    savedAlarmAt > deps.now() &&
    savedAlarmAt <= deadline;

  const scheduleVisitor = async (id: string) => {
    const visitor = listOpen().find((connection) => connection.id === id);

    if (
      !visitor ||
      visitor.admission ||
      alarmCovers(visitorDeadline(visitor.connectedAt, visitor.lastPing))
    ) {
      return;
    }

    try {
      await apply((room) => room.schedule());
    } catch (error) {
      deps.report("visitor_alarm_failed", String(error));
      close(id, CONNECTION_FAILED, "Could not schedule Visitor expiry");
    }
  };

  return {
    alarm: async () => {
      await serialize(async () => {
        if (unsupported) {
          adopt(await store.load(deps.now()));

          return;
        }

        await flush();
        await apply((room) => room.alarm());
        await flush();
      });
    },

    closed: async (id: string) => {
      await serialize(async () => {
        retire(id);
        await flush();
      });
    },

    connect: async (
      id: string,
      protocolVersion: number | null,
      token: string | null = null
    ) => {
      const rejection = refuse(protocolVersion);

      if (rejection) {
        close(id, rejection.code, rejection.reason);

        return;
      }

      const others = listOpen().filter((connection) => connection.id !== id);
      const capacity = roomForConnection(others, rejoining);

      if (capacity.kind === "full") {
        close(id, ROOM_BUSY.code, ROOM_BUSY.reason);

        return;
      }

      if (capacity.closeVisitorId !== null) {
        close(capacity.closeVisitorId, ROOM_BUSY.code, ROOM_BUSY.reason);
      }

      if (hasToken(token)) {
        rejoining.add(id);
        await serialize(async () => {
          try {
            if (connections.sender(id) && hasToken(token)) {
              await apply(
                (room) => room.receive(id, { name: "", token, type: "join" }),
                { sender: id }
              );
            }
          } catch (error) {
            deps.report("rejoin_failed", String(error));
            close(id, CONNECTION_FAILED, "Could not rejoin Room");
          } finally {
            rejoining.delete(id);
          }

          await scheduleVisitor(id);
        });

        return;
      }

      if (stored) {
        const { seats } = stageSeats(listOpen());
        send(id, planRoom(stored, seats, deps).viewFor(id));
      }

      await serialize(async () => {
        await scheduleVisitor(id);
      });
    },

    create: async (code: string) =>
      await serialize(async () => {
        if (stored || unsupported) {
          return false;
        }

        await apply((room) => room.reconcile(), {
          from: newStoredRoom(code, deps.now()),
        });

        return true;
      }),

    enforceProtocol: (id: string, protocolVersion: number | null) => {
      if (stored && protocolVersion !== PROTOCOL_VERSION) {
        close(id, RELOAD_REQUIRED_CLOSE_CODE, "Reload required");
      }
    },

    errored: async (id: string) => {
      await serialize(async () => {
        close(id, CONNECTION_FAILED, "Connection failed");
        await flush();
      });
    },

    exists: () => stored !== null || unsupported,

    load: async () => {
      await serialize(async () => {
        adopt(await store.load(deps.now()));
      });
    },

    receive: async (id: string, frame: RoomFrame) => {
      await serialize(async () => {
        await receiveFrame(id, frame);
      });
    },

    rejectConnect,

    start: async () => {
      await serialize(async () => {
        if (!stored) {
          return;
        }

        await apply((room) => room.reconcile());
        await flush();
      });
    },
  };
};
