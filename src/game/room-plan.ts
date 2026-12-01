import { isAvatar, pickAvatar, takenAvatars } from "./avatars";
import type { Random } from "./cards";
import { isRoomCommand } from "./client-message";
import type { ClientMessage, GameCommand } from "./client-message";
import {
  addBot,
  addPlayer,
  backToLobby,
  chat,
  configure,
  findPlayer,
  GameError,
  hasHumans,
  evict,
  makeHost,
  nextRound,
  playFor,
  playMove,
  reactToChat,
  startGame,
} from "./engine";
import type { Eviction } from "./engine";
import { MAX_SPECTATORS, rejectWatchInstead } from "./moves";
import {
  cleanName,
  listSeqsOf,
  RECEIPT_LIMIT,
  ROOM_REMOVED_CLOSE_CODE,
  VISITOR_EXPIRED_CLOSE_CODE,
  toRoomPreview,
  TYPING_RELAY_MS,
  TYPING_SHOWN_MS,
  toStateMessage,
} from "./protocol";
import type { PreviewMessage, ServerMessage } from "./protocol";
import { admittedAt, isSeat, isSpectator } from "./stored-room";
import type { Admission, StoredRoom } from "./stored-room";
import {
  heartbeatDeadline,
  nextAlarmAt,
  runTimers,
  syncTimers,
  visitorDeadline,
} from "./timers";

const HEARTBEAT_CLOSE_CODE = 1001;

const connectionDeadline = ({
  admission,
  connectedAt,
  lastPing,
}: OpenConnection) =>
  admission
    ? heartbeatDeadline(admittedAt(admission), lastPing)
    : visitorDeadline(connectedAt, lastPing);

export const JOIN_FIRST = "Join the room first.";

const withoutPlayer = <T>(byPlayer: Partial<Record<string, T>>, id: string) =>
  Object.fromEntries(
    Object.entries(byPlayer).filter(([playerId]) => playerId !== id)
  );

export interface OpenConnection {
  id: string;
  admission: Admission | null;
  /** When the Room accepted the connection, in epoch milliseconds. */
  connectedAt: number;
  lastPing: Date | null;
}

/** The room's view of its open connections, seated or not. */
export interface Seats {
  connections: () => Iterable<OpenConnection>;
  assign: (connectionId: string, admission: Admission | null) => void;
}

export interface PlanDeps {
  now: () => number;
  random: Random;
  newId: () => string;
}

/**
 * Something the Room must do, in order: reply to the sender, broadcast
 * the live table to admitted connections and the join preview to visitors,
 * relay a passing message to every other admitted connection, or close a
 * connection. Live broadcasts carry new list entries only.
 */
export type RoomEffect =
  | { type: "reply"; message: ServerMessage }
  | { type: "broadcast"; message: ServerMessage; preview: PreviewMessage }
  | { type: "relay"; message: ServerMessage; except: string[] }
  | { type: "close"; connectionId: string; code: number; reason: string };

type PlannedEffect =
  | Exclude<RoomEffect, { type: "broadcast" }>
  | { type: "broadcast" };

/**
 * What the Room does after a call: save the room and set the alarm for
 * `alarmAt` (or delete the room when `expired`), then carry out `effects` in
 * order.
 */
export interface RoomOutcome {
  effects: RoomEffect[];
  expired: boolean;
  alarmAt: number;
  save: true;
}

/** What the Room does for a message that changes nothing to save: carry out `effects`. */
export interface RoomPassing {
  effects: RoomEffect[];
  save: false;
}

const reply = (message: ServerMessage) =>
  ({ message, type: "reply" }) satisfies PlannedEffect;

const BROADCAST = { type: "broadcast" } satisfies PlannedEffect;

const passing = (effects: RoomEffect[]) =>
  ({ effects, save: false }) satisfies RoomPassing;

const rejection = (message: string, requestId?: string, stale = false) =>
  reply(
    requestId === undefined
      ? { message, type: "error" }
      : {
          message,
          requestId,
          stale,
          type: "rejected",
        }
  );

const rejectWatch = (message: string) =>
  passing([reply({ message, type: "watchError" })]);

const attempt = (run: () => RoomOutcome | RoomPassing, requestId?: string) => {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof GameError)) {
      throw error;
    }

    return passing([rejection(error.message, requestId, error.stale)]);
  }
};

/**
 * The rules of a room around its game: who is seated, rejoining by token,
 * remembering each player's last move, eviction, presence and the clocks.
 * Every call updates the stored room in place, stages Seat changes in `seats`
 * and returns what the Room must do. `receive` takes any message from a
 * connection; typing and sync change nothing to save, so they come back as
 * `RoomPassing`. The Room owns saving, committing Seats and delivery.
 */
export const planRoom = (stored: StoredRoom, seats: Seats, deps: PlanDeps) => {
  const { game } = stored;

  const seatedConnections = (playerId: string) =>
    [...seats.connections()].filter(
      (connection) =>
        isSeat(connection.admission) &&
        connection.admission.playerId === playerId
    );

  const admissionOf = (connectionId: string) =>
    [...seats.connections()].find(
      (connection) => connection.id === connectionId
    )?.admission ?? null;

  const seatOf = (connectionId: string) => {
    const admission = admissionOf(connectionId);

    return isSeat(admission) ? admission : null;
  };

  const spectatorCount = () =>
    [...seats.connections()].filter(({ admission }) => isSpectator(admission))
      .length;

  const seatedPlayer = (connectionId: string) => {
    const playerId = seatOf(connectionId)?.playerId;

    if (playerId === undefined || !findPlayer(game, playerId)) {
      throw new GameError(JOIN_FIRST);
    }

    return playerId;
  };

  const typing: (connectionId: string, active: boolean) => RoomEffect[] = (
    connectionId,
    active
  ) => {
    const sender = seatOf(connectionId);

    if (!sender || !findPlayer(game, sender.playerId)) {
      return [];
    }

    const now = deps.now();
    const last = sender.typing;

    if (
      active
        ? last !== null && now - last.at < TYPING_RELAY_MS
        : last?.active !== true
    ) {
      return [];
    }

    seats.assign(connectionId, {
      ...sender,
      typing: { active, at: active ? now : (last?.at ?? now) },
    });

    const siblings = seatedConnections(sender.playerId);

    if (
      !active &&
      siblings.some(({ id, admission }) => {
        const other = isSeat(admission) ? admission.typing : null;

        return (
          id !== connectionId &&
          other?.active === true &&
          now - other.at < TYPING_SHOWN_MS
        );
      })
    ) {
      return [];
    }

    return [
      {
        except: siblings.map(({ id }) => id),
        message: { active, playerId: sender.playerId, type: "typing" },
        type: "relay",
      },
    ];
  };

  const seat = (connectionId: string, playerId: string) => {
    seats.assign(connectionId, {
      playerId,
      seatedAt: deps.now(),
      typing: null,
    });
  };

  const welcome = (playerId: string, token: string) =>
    reply({
      playerId,
      receipts: stored.receipts[playerId] ?? [],
      token,
      type: "welcome",
    });

  const snapshot = () =>
    toStateMessage(stored.code, game, {}, spectatorCount());

  const preview = () => toRoomPreview(stored.code, game, spectatorCount());

  const broadcastMessage = () => {
    const message = toStateMessage(
      stored.code,
      game,
      stored.broadcastSeqs,
      spectatorCount()
    );

    stored.broadcastSeqs = listSeqsOf(game);

    return message;
  };

  const finish = (planned: PlannedEffect[], expired = false) => {
    const now = deps.now();
    syncTimers(stored, now);

    let broadcast: ServerMessage | undefined;

    const effects = planned.map((effect) => {
      if (effect.type !== "broadcast") {
        return effect;
      }

      broadcast ??= broadcastMessage();

      return {
        message: broadcast,
        preview: preview(),
        type: "broadcast",
      } satisfies RoomEffect;
    });

    const closing = new Set(
      planned.flatMap((effect) =>
        effect.type === "close" ? [effect.connectionId] : []
      )
    );

    const deadlines = [...seats.connections()].flatMap((connection) =>
      closing.has(connection.id) ? [] : [connectionDeadline(connection)]
    );

    const outcome: RoomOutcome = {
      alarmAt: nextAlarmAt(stored, deadlines),
      effects,
      expired,
      save: true,
    };

    return outcome;
  };

  const onlyBotsLeft = () => game.players.length > 0 && !hasHumans(game);

  const touch = () => {
    stored.lastActiveAt = deps.now();
  };

  const joinSeat = (
    connectionId: string,
    rawName: string,
    token: string | null,
    avatar: number | undefined
  ) => {
    const joined = seatOf(connectionId);
    const joinedToken = joined ? stored.tokens[joined.playerId] : undefined;

    if (joined && joinedToken !== undefined) {
      return welcome(joined.playerId, joinedToken);
    }

    const known = Object.entries(stored.tokens).find(
      ([, saved]) => saved === token
    );

    const knownPlayer = known ? findPlayer(game, known[0]) : undefined;

    if (knownPlayer && token !== null) {
      knownPlayer.connected = true;
      seat(connectionId, knownPlayer.id);

      return welcome(knownPlayer.id, token);
    }

    const name = cleanName(rawName);

    if (name === "") {
      throw new GameError("Enter a name to join.");
    }

    const playerId = deps.newId();
    const newToken = deps.newId();
    addPlayer(
      game,
      playerId,
      name,
      isAvatar(avatar)
        ? avatar
        : pickAvatar(deps.random(), takenAvatars(game.players))
    );
    stored.tokens[playerId] = newToken;
    seat(connectionId, playerId);

    return welcome(playerId, newToken);
  };

  const removeFromRoom = (
    playerId: string,
    eviction: Eviction,
    { keepConnectionId }: { keepConnectionId?: string } = {}
  ) => {
    evict(game, playerId, eviction, deps.random);
    stored.tokens = withoutPlayer(stored.tokens, playerId);
    stored.receipts = withoutPlayer(stored.receipts, playerId);
    const reason = eviction.how === "kicked" ? "kicked" : "left";

    return seatedConnections(playerId).flatMap((connection) => {
      if (connection.id === keepConnectionId) {
        return [];
      }

      seats.assign(connection.id, null);

      return [
        {
          code: ROOM_REMOVED_CLOSE_CODE,
          connectionId: connection.id,
          reason,
          type: "close",
        } satisfies PlannedEffect,
      ];
    });
  };

  const act = (playerId: string, command: GameCommand) => {
    const { random } = deps;
    const none: PlannedEffect[] = [];

    switch (command.type) {
      case "start": {
        startGame(game, playerId, random, command.moveSeq);
        break;
      }

      case "hit":
      case "stay":
      case "choose": {
        if (command.forId !== undefined && command.forId !== playerId) {
          playFor(game, playerId, command.forId, command, random);
          // WARNING: restart the offline clock, or the auto-move can beat the host when the game waits on the same player again.
          stored.stall = null;
        } else {
          playMove(game, playerId, command, random);
        }

        break;
      }

      case "nextRound": {
        nextRound(game, playerId, random, command.moveSeq);
        break;
      }

      case "lobby": {
        backToLobby(game, playerId, command.moveSeq);
        break;
      }

      case "addBot": {
        addBot(game, playerId, deps.newId(), random);
        break;
      }

      case "configure": {
        const { botSpeed, locked, targetScore } = command;
        configure(game, playerId, {
          ...(botSpeed !== undefined && { botSpeed }),
          ...(locked !== undefined && { locked }),
          ...(targetScore !== undefined && { targetScore }),
        });
        break;
      }

      case "kick": {
        return removeFromRoom(command.playerId, {
          by: playerId,
          how: "kicked",
        });
      }

      case "makeHost": {
        makeHost(game, playerId, command.playerId);
        break;
      }

      case "react": {
        reactToChat(game, playerId, command.messageId, command.emoji);
        break;
      }

      case "leave": {
        return removeFromRoom(playerId, { how: "left" });
      }

      default: {
        command satisfies never;
      }
    }

    return none;
  };

  const markOfflineIfUnseated = (playerId: string) => {
    const player = findPlayer(game, playerId);

    if (
      player?.connected === true &&
      seatedConnections(playerId).length === 0
    ) {
      player.connected = false;

      return true;
    }

    return false;
  };

  const dropSilentConnections = (now: number) => {
    const silentIds = new Set<string>();
    const closes: PlannedEffect[] = [];

    let changed = false;

    for (const connection of seats.connections()) {
      const { admission, connectedAt, id, lastPing } = connection;

      if (now < connectionDeadline(connection)) {
        continue;
      }

      if (isSeat(admission)) {
        silentIds.add(admission.playerId);
      } else if (admission) {
        changed = true;
      }

      const expired =
        !admission && now < heartbeatDeadline(connectedAt, lastPing);

      seats.assign(id, null);

      closes.push(
        expired
          ? {
              code: VISITOR_EXPIRED_CLOSE_CODE,
              connectionId: id,
              reason: "Join or watch to stay connected",
              type: "close",
            }
          : {
              code: HEARTBEAT_CLOSE_CODE,
              connectionId: id,
              reason: "Heartbeat timed out",
              type: "close",
            }
      );
    }

    for (const id of silentIds) {
      if (markOfflineIfUnseated(id)) {
        changed = true;
      }
    }

    return { changed, closes };
  };

  const viewFor = (connectionId: string) =>
    admissionOf(connectionId) ? snapshot() : preview();

  const handleChat = (connectionId: string, text: string) =>
    attempt(() => {
      chat(game, seatedPlayer(connectionId), text);
      touch();

      return finish([BROADCAST, ...typing(connectionId, false)]);
    });

  const handleCommand = (connectionId: string, command: GameCommand) => {
    const { requestId } = command;

    return attempt(() => {
      const playerId = seatedPlayer(connectionId);
      const receipts = stored.receipts[playerId] ?? [];

      // WARNING: confirm a retried move that already counted instead of playing it twice.
      if (requestId !== undefined && receipts.includes(requestId)) {
        return passing([reply({ requestId, type: "accepted" })]);
      }

      const closes = act(playerId, command);
      touch();

      const effects =
        requestId === undefined
          ? [BROADCAST, ...closes]
          : [BROADCAST, reply({ requestId, type: "accepted" }), ...closes];

      if (requestId !== undefined && !isRoomCommand(command)) {
        stored.receipts[playerId] = [...receipts, requestId].slice(
          -RECEIPT_LIMIT
        );
      }

      return finish(effects, onlyBotsLeft());
    }, requestId);
  };

  const handleJoin = (
    connectionId: string,
    name: string,
    token: string | null,
    avatar?: number
  ) =>
    attempt(() => {
      const joined = joinSeat(connectionId, name, token, avatar);
      touch();

      return finish([joined, reply(snapshot()), BROADCAST]);
    });

  const handleWatch = (connectionId: string) => {
    const admission = admissionOf(connectionId);

    if (isSeat(admission)) {
      return rejectWatch("Leave the room before choosing Watch.");
    }

    if (admission) {
      return passing([reply({ type: "watching" }), reply(snapshot())]);
    }

    if (game.settings.locked) {
      return rejectWatch("This room is locked. Ask the host to unlock it.");
    }

    if (spectatorCount() >= MAX_SPECTATORS) {
      return rejectWatch(
        "The spectator limit has been reached. You can still join as a player if there's room."
      );
    }

    seats.assign(connectionId, { watchedAt: deps.now() });
    touch();

    return finish([reply({ type: "watching" }), reply(snapshot()), BROADCAST]);
  };

  const handleWatchInstead = (connectionId: string) => {
    const playerId = seatOf(connectionId)?.playerId;

    if (playerId === undefined || !findPlayer(game, playerId)) {
      return rejectWatch(JOIN_FIRST);
    }

    const blocked = rejectWatchInstead(game, playerId, spectatorCount());

    if (blocked !== null) {
      return rejectWatch(blocked);
    }

    touch();

    const closes = removeFromRoom(
      playerId,
      { how: "leftToWatch" },
      {
        keepConnectionId: connectionId,
      }
    );

    seats.assign(connectionId, { watchedAt: deps.now() });

    return finish([
      reply({ type: "watching" }),
      reply(snapshot()),
      BROADCAST,
      ...closes,
    ]);
  };

  const handleStopWatching = (connectionId: string) => {
    if (!isSpectator(admissionOf(connectionId))) {
      return passing([]);
    }

    seats.assign(connectionId, null);
    touch();

    return finish([BROADCAST]);
  };

  const receive = (connectionId: string, message: ClientMessage) => {
    const { type } = message;

    if (type === "join") {
      return handleJoin(
        connectionId,
        message.name,
        message.token,
        message.avatar
      );
    }

    if (type === "chat") {
      return handleChat(connectionId, message.text);
    }

    if (type === "typing") {
      return passing(typing(connectionId, message.active));
    }

    if (type === "sync") {
      return passing([reply(viewFor(connectionId))]);
    }

    if (type === "watch") {
      return handleWatch(connectionId);
    }

    if (type === "watchInstead") {
      return handleWatchInstead(connectionId);
    }

    if (type === "stopWatching") {
      return handleStopWatching(connectionId);
    }

    return handleCommand(connectionId, message);
  };

  return {
    alarm: () => {
      const now = deps.now();
      const dropped = dropSilentConnections(now);

      if (dropped.changed) {
        syncTimers(stored, now);
      }

      const hasAdmission = [...seats.connections()].some(
        ({ admission }) => admission !== null
      );

      const { changed, expired } = runTimers(
        stored,
        now,
        deps.random,
        hasAdmission
      );

      const effects: PlannedEffect[] =
        changed || dropped.changed
          ? [...dropped.closes, BROADCAST]
          : dropped.closes;

      return finish(effects, expired);
    },

    disconnect: (departures: readonly Admission[]) => {
      let changed = false;

      for (const admission of departures) {
        if (!isSeat(admission)) {
          changed = true;
          continue;
        }

        if (markOfflineIfUnseated(admission.playerId)) {
          changed = true;
        }
      }

      if (departures.length > 0) {
        touch();
      }

      return finish(changed ? [BROADCAST] : []);
    },

    receive,

    schedule: () => finish([]),

    reconcile: () => {
      const seated = new Set(
        Array.from(seats.connections(), (connection) =>
          isSeat(connection.admission)
            ? connection.admission.playerId
            : undefined
        )
      );

      let changed = false;

      for (const player of game.players) {
        const connected = player.bot || seated.has(player.id);

        if (connected !== player.connected) {
          player.connected = connected;
          changed = true;
        }
      }

      return finish(changed ? [BROADCAST] : []);
    },

    viewFor,
  };
};
