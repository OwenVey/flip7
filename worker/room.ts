import { Server } from "partyserver";
import type { Connection, WSMessage } from "partyserver";

import { HEARTBEAT_PING, HEARTBEAT_PONG } from "../src/game/protocol";
import type { ServerMessage } from "../src/game/protocol";
import { createRoom } from "../src/game/room";
import type { RoomConnections, RoomDeps } from "../src/game/room";
import type { Admission } from "../src/game/stored-room";
import { withServerConnectionId } from "./connection-id";
import { createRoomStore } from "./room-store";

const UINT32_RANGE = 2 ** 32;

const random = () => {
  const [value = 0] = crypto.getRandomValues(new Uint32Array(1));

  return value / UINT32_RANGE;
};

const logFailure = (event: string, detail: string) => {
  console.error({ detail, event });
};

const deps: RoomDeps = {
  newId: () => crypto.randomUUID(),
  now: () => Date.now(),
  random,
  report: logFailure,
};

const RETIRED = { retired: true } as const;

type SocketState = Admission | typeof RETIRED;

type RoomConnection = Connection<SocketState>;

const isRetired = (state: SocketState | null) =>
  state !== null && "retired" in state;

const admissionOf = (state: SocketState | null) =>
  state === null || "retired" in state ? null : state;

/**
 * The Room's Durable Object. It maps PartyServer callbacks onto the Room and
 * gives the Room its storage and sockets; the Room decides everything else.
 */
export class GameRoom extends Server<Env> {
  static override options = { hibernate: true };

  private readonly store = createRoomStore(this.ctx.storage);

  private readonly handling = new Map<string, RoomConnection>();

  private readonly room = createRoom({
    connections: this.roomConnections(),
    deps,
    store: this.store,
  });

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(HEARTBEAT_PING, HEARTBEAT_PONG)
    );
    void ctx.blockConcurrencyWhile(async () => {
      await this.room.load();
    });
  }

  async create(code: string) {
    return await this.room.create(code);
  }

  exists() {
    return this.room.exists();
  }

  override async fetch(request: Request) {
    if (!this.room.exists()) {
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
    await this.room.start();
  }

  override async onConnect(connection: RoomConnection) {
    await this.handle(connection, () => {
      this.room.connect(connection.id);
    });
  }

  override async onMessage(connection: RoomConnection, data: WSMessage) {
    await this.handle(connection, async () => {
      await this.room.receive(connection.id, data);
    });
  }

  override async onClose(connection: RoomConnection) {
    // WARNING: PartyServer can call onClose after the socket disappears from getConnections.
    await this.handle(connection, async () => {
      await this.room.closed(connection.id);
    });
  }

  override async onError(connection: RoomConnection) {
    await this.handle(connection, async () => {
      await this.room.errored(connection.id);
    });
  }

  override async onAlarm() {
    await this.store.refreshAlarm();
    await this.room.alarm();
  }

  private async handle(
    connection: RoomConnection,
    run: () => Promise<void> | void
  ) {
    this.handling.set(connection.id, connection);

    try {
      await run();
    } finally {
      if (this.handling.get(connection.id) === connection) {
        this.handling.delete(connection.id);
      }
    }
  }

  private socket(id: string) {
    return this.getConnection<SocketState>(id) ?? this.handling.get(id) ?? null;
  }

  private roomConnections() {
    const frames = new WeakMap<ServerMessage, string>();
    const retired = new WeakSet<RoomConnection>();

    const retiredConnection = (connection: RoomConnection) =>
      retired.has(connection) || isRetired(connection.state);

    return {
      admit: (id, admission) => {
        const connection = this.getConnection<SocketState>(id);

        if (!connection || retiredConnection(connection)) {
          return "gone";
        }

        connection.setState(admission);

        return "admitted";
      },
      close: (id, code, reason) => {
        try {
          this.socket(id)?.close(code, reason);
        } catch {
          // WARNING: The transport can throw after the socket has been retired.
        }
      },
      open: () => {
        const open = [];

        for (const connection of this.getConnections<SocketState>()) {
          if (connection.readyState === WebSocket.OPEN) {
            open.push({
              admission: admissionOf(connection.state),
              id: connection.id,
              lastPing: this.ctx.getWebSocketAutoResponseTimestamp(connection),
              retired: retiredConnection(connection),
            });
          }
        }

        return open;
      },
      retire: (id) => {
        const connection = this.socket(id);

        if (!connection || retiredConnection(connection)) {
          return null;
        }

        const held = admissionOf(connection.state);
        retired.add(connection);

        try {
          // WARNING: A failed close can leave the socket OPEN, including across hibernation.
          connection.setState(RETIRED);
        } catch (error) {
          logFailure("socket_retire_failed", String(error));
        }

        return held;
      },
      send: (id, message) => {
        const connection = this.socket(id);

        if (
          connection?.readyState !== WebSocket.OPEN ||
          retiredConnection(connection)
        ) {
          return;
        }

        let frame = frames.get(message);

        if (frame === undefined) {
          frame = JSON.stringify(message);
          frames.set(message, frame);
        }

        connection.send(frame);
      },
    } satisfies RoomConnections;
  }
}
