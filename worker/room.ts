import { Server } from "partyserver";
import type { Connection, WSMessage } from "partyserver";

import { parseClientMessage } from "../src/game/client-message";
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
  Seats,
  StoredRoom,
} from "../src/game/room";
import { withServerConnectionId } from "./connection-id";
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

const isOpen = (connection: RoomConnection) => {
  const { state } = connection;

  return (
    connection.readyState === WebSocket.OPEN && !(state && "retired" in state)
  );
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

    await this.apply(
      (room) => room.reconcile(),
      newStoredRoom(code, Date.now())
    );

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
    await this.flushDepartures();

    if (
      !this.stored ||
      !isOpen(ws) ||
      ArrayBuffer.isView(data) ||
      data instanceof ArrayBuffer
    ) {
      return;
    }

    const message = parseClientMessage(data);

    if (message) {
      await this.apply(
        (room) => room.receive(ws.id, message),
        this.stored,
        ws.id
      );
    } else {
      this.send(
        ws,
        JSON.stringify({
          message: "That message wasn't understood.",
          type: "error",
        })
      );
    }

    await this.flushDepartures();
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

      if (
        connection.readyState === WebSocket.OPEN &&
        !(state && "retired" in state)
      ) {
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
    const { state } = connection;

    if (state && "retired" in state) {
      return;
    }

    // WARNING: A failed close can leave the socket OPEN, including across hibernation.
    connection.setState(RETIRED);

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

  private async apply(
    plan: (room: ReturnType<typeof createRoom>) => RoomOutcome | RoomPassing,
    stored = this.stored,
    sender?: string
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

    for (const [id, admission] of changes) {
      const connection = this.getConnection<SocketState>(id);

      if (connection) {
        connection.setState(admission);
      } else if (admission && this.stored) {
        this.departures.push(admission);
      }
    }

    const frames = new Map<ServerMessage, string>();
    deliver(result, {
      seats,
      sender,
      transport: {
        close: (id, code, reason) => {
          const connection = this.getConnection<SocketState>(id);

          if (connection) {
            this.close(connection, code, reason);
          }
        },
        send: (id, message) => {
          const connection = this.getConnection<SocketState>(id);

          if (connection && isOpen(connection)) {
            let frame = frames.get(message);

            if (frame === undefined) {
              frame = JSON.stringify(message);
              frames.set(message, frame);
            }

            this.send(connection, frame);
          }
        },
      },
    });

    if (result.save && result.expired) {
      this.closeRoomConnections();
    }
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
