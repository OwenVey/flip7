import { Server } from "partyserver";
import type { Connection, WSMessage } from "partyserver";

import { parseClientMessage } from "../src/game/client-message";
import type { ClientMessage } from "../src/game/client-message";
import { findPlayer } from "../src/game/engine";
import {
  HEARTBEAT_PING,
  HEARTBEAT_PONG,
  ROOM_MISSING_CLOSE_CODE,
} from "../src/game/protocol";
import type { ServerMessage } from "../src/game/protocol";
import { createRoom, deliver, newStoredRoom } from "../src/game/room";
import type {
  Admission,
  OpenConnection,
  RoomOutcome,
  RoomPassing,
  RoomTransport,
  Seats,
  StoredRoom,
} from "../src/game/room";
import { withServerConnectionId } from "./connection-id";
import { createRoomRequestLimits } from "./room-request-limits";
import { createRoomStore } from "./room-store";

const UINT32_RANGE = 2 ** 32;

const random = () => {
  const [value = 0] = crypto.getRandomValues(new Uint32Array(1));

  return value / UINT32_RANGE;
};

const deps = {
  newId: () => crypto.randomUUID(),
  now: () => Date.now(),
  random,
};

const RETIRED = { retired: true } as const;

type SocketState = Admission | typeof RETIRED;

type RoomConnection = Connection<SocketState>;

const isRetired = (state: SocketState | null) =>
  state !== null && "retired" in state;

const isOpen = (connection: RoomConnection) =>
  connection.readyState === WebSocket.OPEN && !isRetired(connection.state);

const logFailure = (event: string, detail: string) => {
  console.error({ detail, event });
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

export class GameRoom extends Server<Env> {
  static override options = { hibernate: true };

  private stored: StoredRoom | null = null;

  private readonly store = createRoomStore(this.ctx.storage);

  private readonly departures: Admission[] = [];

  private readonly requestLimits = createRoomRequestLimits();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(HEARTBEAT_PING, HEARTBEAT_PONG)
    );
    void ctx.blockConcurrencyWhile(async () => {
      this.stored = await this.store.load();

      if (!this.stored) {
        this.closeRoomConnections();
      }
    });
  }

  async create(code: string) {
    if (this.stored) {
      return false;
    }

    await this.apply((room) => room.reconcile(), {
      stored: newStoredRoom(code, Date.now()),
    });

    return true;
  }

  exists() {
    return this.stored !== null;
  }

  override async fetch(request: Request) {
    if (!this.stored) {
      return new Response("Room not found", { status: 404 });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }

    return await super.fetch(
      withServerConnectionId(request, crypto.randomUUID())
    );
  }

  override async onStart() {
    await this.apply((room) => room.reconcile());
    await this.flushDepartures();
  }

  override onConnect(connection: RoomConnection) {
    if (!this.stored) {
      this.close(connection, ROOM_MISSING_CLOSE_CODE, "Room closed");

      return;
    }

    const { seats } = stageSeats(this.openConnections());
    const room = createRoom(this.stored, seats, deps);

    this.send(connection, JSON.stringify(room.viewFor(connection.id)));
  }

  override async onMessage(ws: RoomConnection, data: WSMessage) {
    await this.tryFlushDepartures();

    if (
      !this.stored ||
      !isOpen(ws) ||
      ArrayBuffer.isView(data) ||
      data instanceof ArrayBuffer
    ) {
      return;
    }

    const message = parseClientMessage(data);

    if (!message) {
      this.reply(ws, {
        message: "That message wasn't understood.",
        type: "error",
      });

      return;
    }

    if (this.limited(ws, message, this.stored)) {
      return;
    }

    try {
      await this.apply((room) => room.receive(ws.id, message), {
        sender: ws.id,
      });
    } catch (error) {
      logFailure("room_message_failed", String(error));

      // WARNING: Only a request ID can settle a pending move safely. An error reply to join makes the browser forget its token.
      if ("requestId" in message && message.requestId !== undefined) {
        this.reply(ws, {
          message: "That move couldn't be saved. Try again.",
          requestId: message.requestId,
          type: "rejected",
        });
      }
    }

    await this.tryFlushDepartures();
  }

  override async onClose(ws: RoomConnection) {
    // WARNING: PartyServer can call onClose after the socket disappears from getConnections.
    this.retire(ws);
    await this.flushDepartures();
  }

  override async onError(ws: RoomConnection) {
    this.close(ws, 1011, "Connection failed");
    await this.flushDepartures();
  }

  override async onAlarm() {
    await this.store.refreshAlarm();
    await this.flushDepartures();
    await this.apply((room) => room.alarm());
    await this.flushDepartures();
  }

  private openConnections() {
    const open: OpenConnection[] = [];

    for (const connection of this.getConnections<SocketState>()) {
      const { state } = connection;

      if (connection.readyState === WebSocket.OPEN && !isRetired(state)) {
        open.push({
          admission: state,
          id: connection.id,
          lastPing: this.ctx.getWebSocketAutoResponseTimestamp(connection),
        });
      }
    }

    return open;
  }

  private retire(connection: RoomConnection) {
    this.requestLimits.disconnect(connection.id);
    const { state } = connection;

    if (isRetired(state)) {
      return;
    }

    try {
      // WARNING: A failed close can leave the socket OPEN, including across hibernation.
      connection.setState(RETIRED);
    } catch (error) {
      logFailure("socket_retire_failed", String(error));
    }

    if (state && this.stored) {
      this.departures.push(state);
    }
  }

  private async flushDepartures() {
    while (this.departures.length > 0) {
      const pending = [...this.departures];
      // oxlint-disable-next-line eslint/no-await-in-loop, react-doctor/async-await-in-loop -- A presence broadcast can retire more sockets. Commit each batch before processing the next.
      await this.apply((room) => room.disconnect(pending));
      this.departures.splice(0, pending.length);
    }
  }

  private async tryFlushDepartures() {
    try {
      await this.flushDepartures();
    } catch (error) {
      logFailure("departures_flush_failed", String(error));
    }
  }

  private async apply(
    plan: (room: ReturnType<typeof createRoom>) => RoomOutcome | RoomPassing,
    {
      sender,
      stored = this.stored,
    }: { sender?: string; stored?: StoredRoom | null } = {}
  ) {
    if (!stored) {
      return;
    }

    const draft = structuredClone(stored);
    const { changes, seats } = stageSeats(this.openConnections());
    const result = plan(createRoom(draft, seats, deps));

    if (result.save) {
      if (result.expired) {
        await this.store.clear();
        this.stored = null;
      } else {
        await this.store.save(draft, result.alarmAt);
        this.stored = draft;
      }
    }

    this.commitSeats(changes);
    deliver(result, { seats, sender, transport: this.transport() });

    if (result.save && result.expired) {
      this.closeRoomConnections();
    }
  }

  private commitSeats(changes: ReadonlyMap<string, Admission | null>) {
    for (const [id, admission] of changes) {
      const connection = this.getConnection<SocketState>(id);

      if (connection) {
        try {
          connection.setState(admission);
        } catch (error) {
          logFailure("socket_admission_failed", String(error));
          this.close(connection, 1011, "Connection failed");

          if (admission && this.stored) {
            this.departures.push(admission);
          }
        }
      } else if (admission && this.stored) {
        this.departures.push(admission);
      }
    }
  }

  private transport() {
    const frames = new Map<ServerMessage, string>();

    const open = (id: string) => {
      const connection = this.getConnection<SocketState>(id);

      return connection && isOpen(connection) ? connection : null;
    };

    return {
      close: (id, code, reason) => {
        const connection = this.getConnection<SocketState>(id);

        if (connection) {
          this.close(connection, code, reason);
        }
      },
      send: (id, message) => {
        const connection = open(id);

        if (!connection) {
          return;
        }

        let frame = frames.get(message);

        if (frame === undefined) {
          frame = JSON.stringify(message);
          frames.set(message, frame);
        }

        this.send(connection, frame);
      },
    } satisfies RoomTransport;
  }

  private limited(
    ws: RoomConnection,
    message: ClientMessage,
    stored: StoredRoom
  ) {
    const admission = ws.state;

    const player =
      admission && "playerId" in admission
        ? findPlayer(stored.game, admission.playerId)
        : undefined;

    const exceeded = this.requestLimits.exceeded(
      message.type,
      ws.id,
      admission !== null,
      player,
      Date.now()
    );

    if (exceeded === "sync") {
      this.close(ws, 1013, "Too many room updates requested");

      return true;
    }

    if (
      (message.type !== "chat" && message.type !== "react") ||
      (player && !exceeded)
    ) {
      return false;
    }

    const notices = {
      chat: "You're sending messages too quickly. Try again in a moment.",
      react: "You're reacting too quickly. Try again in a moment.",
    };

    const notice = player ? notices[message.type] : "Join the room first.";

    if (message.type === "react" && message.requestId !== undefined) {
      this.reply(ws, {
        message: notice,
        requestId: message.requestId,
        type: "rejected",
      });
    } else {
      this.reply(ws, { message: notice, type: "error" });
    }

    return true;
  }

  private reply(connection: RoomConnection, message: ServerMessage) {
    this.send(connection, JSON.stringify(message));
  }

  private closeRoomConnections() {
    for (const connection of this.getConnections<SocketState>()) {
      this.close(connection, ROOM_MISSING_CLOSE_CODE, "Room closed");
    }
  }

  private close(connection: RoomConnection, code: number, reason: string) {
    this.retire(connection);

    try {
      connection.close(code, reason);
    } catch {
      // WARNING: The transport can throw after the socket has been retired.
    }
  }

  private send(connection: RoomConnection, frame: string) {
    try {
      connection.send(frame);
    } catch {
      this.close(connection, 1011, "Send failed");
    }
  }
}
