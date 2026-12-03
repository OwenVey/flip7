import { isAvatar, pickAvatar, takenAvatars } from "./avatars";
import type { Random } from "./cards";
import type { ClientMessage } from "./client-message";
import { addPlayer, evict, findPlayer, GameError } from "./engine";
import type { Eviction } from "./engine";
import { MAX_PLAYERS, MAX_SPECTATORS, rejectWatchInstead } from "./moves";
import {
  cleanName,
  PROTOCOL_VERSION,
  RELOAD_REQUIRED_CLOSE_CODE,
  ROOM_BUSY_CLOSE_CODE,
  ROOM_MISSING_CLOSE_CODE,
  ROOM_UPDATING_CLOSE_CODE,
} from "./protocol";
import { isSeat, isSpectator } from "./stored-room";
import type { Admission, StoredRoom } from "./stored-room";

const TABS_PER_PLAYER = 4;

export const MAX_VISITORS = MAX_PLAYERS + MAX_SPECTATORS;

export const MAX_CONNECTIONS =
  MAX_PLAYERS * TABS_PER_PLAYER + MAX_SPECTATORS + MAX_VISITORS;

export const JOIN_FIRST = "Join the room first.";

const ROOM_BUSY = { code: ROOM_BUSY_CLOSE_CODE, reason: "Room busy" } as const;

export interface OpenConnection {
  id: string;
  admission: Admission | null;
  /** When the Room accepted the connection, in epoch milliseconds. */
  connectedAt: number;
  lastPing: Date | null;
}

/** The Room plan's view of open connections and their staged admissions. */
export interface Seats {
  connections: () => Iterable<OpenConnection>;
  assign: (connectionId: string, admission: Admission | null) => void;
}

export interface AdmissionDeps {
  now: () => number;
  random: Random;
  newId: () => string;
}

type AdmissionMessage = Extract<
  ClientMessage,
  { type: "join" | "watch" | "watchInstead" | "stopWatching" }
>;

export type AdmissionRequest =
  | AdmissionMessage
  | { type: "rejoin"; token: string };

export const isAdmissionMessage = (
  message: ClientMessage
): message is AdmissionMessage =>
  message.type === "join" ||
  message.type === "watch" ||
  message.type === "watchInstead" ||
  message.type === "stopWatching";

type AdmissionDecision =
  | { kind: "joined"; playerId: string }
  | { kind: "alreadyWatching" }
  | { kind: "startedWatching"; removedSeats: string[] }
  | { kind: "stoppedWatching" }
  | { kind: "watchError"; message: string }
  | { kind: "preview" }
  | { kind: "unchanged" };

interface AdmissionContext {
  stored: StoredRoom;
  seats: Seats;
  deps: AdmissionDeps;
  connectionId: string;
}

export const admissionFor = (seats: Seats, id: string) =>
  [...seats.connections()].find((connection) => connection.id === id)
    ?.admission ?? null;

export const seatedConnections = (seats: Seats, playerId: string) =>
  [...seats.connections()].filter(
    ({ admission }) => isSeat(admission) && admission.playerId === playerId
  );

export const countSpectators = (seats: Seats) =>
  [...seats.connections()].filter(({ admission }) => isSpectator(admission))
    .length;

const playerForToken = (stored: StoredRoom, token: string) => {
  const binding = Object.entries(stored.tokens).find(
    ([, saved]) => saved === token
  );

  return binding && findPlayer(stored.game, binding[0]);
};

const withoutPlayer = <T>(byPlayer: Partial<Record<string, T>>, id: string) =>
  Object.fromEntries(
    Object.entries(byPlayer).filter(([playerId]) => playerId !== id)
  );

export const evictFromRoom = (
  stored: StoredRoom,
  seats: Seats,
  {
    playerId,
    eviction,
    random,
    keepConnectionId,
  }: {
    playerId: string;
    eviction: Eviction;
    random: Random;
    keepConnectionId?: string;
  }
) => {
  evict(stored.game, playerId, eviction, random);
  stored.tokens = withoutPlayer(stored.tokens, playerId);
  stored.receipts = withoutPlayer(stored.receipts, playerId);

  const removed = seatedConnections(seats, playerId).filter(
    ({ id }) => id !== keepConnectionId
  );

  for (const { id } of removed) {
    seats.assign(id, null);
  }

  return removed.map(({ id }) => id);
};

const join = (
  { connectionId, deps, seats, stored }: AdmissionContext,
  request: Extract<AdmissionRequest, { type: "join" | "rejoin" }>
) => {
  const { game } = stored;
  const current = admissionFor(seats, connectionId);

  if (
    request.type === "join" &&
    isSeat(current) &&
    findPlayer(game, current.playerId)
  ) {
    stored.lastActiveAt = deps.now();

    return {
      kind: "joined",
      playerId: current.playerId,
    } satisfies AdmissionDecision;
  }

  // WARNING: An already bound token must resume its player even if a retried join supplies a different name.
  const known = playerForToken(stored, request.token);
  let playerId: string;

  if (known) {
    known.connected = true;
    playerId = known.id;
  } else {
    if (request.type === "rejoin") {
      return { kind: "preview" } satisfies AdmissionDecision;
    }

    const name = cleanName(request.name);

    if (name === "") {
      throw new GameError("Enter a name to join.");
    }

    playerId = deps.newId();
    addPlayer(
      game,
      playerId,
      name,
      isAvatar(request.avatar)
        ? request.avatar
        : pickAvatar(deps.random(), takenAvatars(game.players))
    );
    stored.tokens[playerId] = request.token;
  }

  seats.assign(connectionId, {
    playerId,
    seatedAt: deps.now(),
    typing: null,
  });
  stored.lastActiveAt = deps.now();

  return { kind: "joined", playerId } satisfies AdmissionDecision;
};

const watch = ({ connectionId, deps, seats, stored }: AdmissionContext) => {
  const current = admissionFor(seats, connectionId);

  if (isSeat(current)) {
    return {
      kind: "watchError",
      message: "Leave the room before choosing Watch.",
    } satisfies AdmissionDecision;
  }

  if (current) {
    return { kind: "alreadyWatching" } satisfies AdmissionDecision;
  }

  if (stored.game.settings.locked) {
    return {
      kind: "watchError",
      message: "This room is locked. Ask the host to unlock it.",
    } satisfies AdmissionDecision;
  }

  if (countSpectators(seats) >= MAX_SPECTATORS) {
    return {
      kind: "watchError",
      message:
        "The spectator limit has been reached. You can still join as a player if there's room.",
    } satisfies AdmissionDecision;
  }

  const now = deps.now();
  seats.assign(connectionId, { watchedAt: now });
  stored.lastActiveAt = now;

  return {
    kind: "startedWatching",
    removedSeats: [],
  } satisfies AdmissionDecision;
};

const watchInstead = ({
  connectionId,
  deps,
  seats,
  stored,
}: AdmissionContext) => {
  const current = admissionFor(seats, connectionId);

  if (!isSeat(current) || !findPlayer(stored.game, current.playerId)) {
    return {
      kind: "watchError",
      message: JOIN_FIRST,
    } satisfies AdmissionDecision;
  }

  const { playerId } = current;

  const blocked = rejectWatchInstead(
    stored.game,
    playerId,
    countSpectators(seats)
  );

  if (blocked !== null) {
    return { kind: "watchError", message: blocked } satisfies AdmissionDecision;
  }

  stored.lastActiveAt = deps.now();

  const removedSeats = evictFromRoom(stored, seats, {
    eviction: { how: "leftToWatch" },
    keepConnectionId: connectionId,
    playerId,
    random: deps.random,
  });

  seats.assign(connectionId, { watchedAt: deps.now() });

  return { kind: "startedWatching", removedSeats } satisfies AdmissionDecision;
};

/** Applies an admission request to the Room draft and stages its Seat changes. */
export const planAdmission = (
  stored: StoredRoom,
  seats: Seats,
  deps: AdmissionDeps,
  connectionId: string,
  request: AdmissionRequest
) => {
  const context: AdmissionContext = { connectionId, deps, seats, stored };

  switch (request.type) {
    case "join":
    case "rejoin": {
      return join(context, request);
    }

    case "watch": {
      return watch(context);
    }

    case "watchInstead": {
      return watchInstead(context);
    }

    case "stopWatching": {
      if (!isSpectator(admissionFor(seats, connectionId))) {
        return { kind: "unchanged" } satisfies AdmissionDecision;
      }

      seats.assign(connectionId, null);
      stored.lastActiveAt = deps.now();

      return { kind: "stoppedWatching" } satisfies AdmissionDecision;
    }

    default: {
      return request satisfies never;
    }
  }
};

type CurrentRoom = StoredRoom | "unsupported" | null;

const rejectProtocol = (room: CurrentRoom, protocolVersion: number | null) =>
  room !== null &&
  room !== "unsupported" &&
  protocolVersion !== PROTOCOL_VERSION
    ? { code: RELOAD_REQUIRED_CLOSE_CODE, reason: "Reload required" }
    : null;

const rejectBeforeCapacity = (
  room: CurrentRoom,
  protocolVersion: number | null
) => {
  if (room === "unsupported") {
    return { code: ROOM_UPDATING_CLOSE_CODE, reason: "Room updating" };
  }

  if (!room) {
    return { code: ROOM_MISSING_CLOSE_CODE, reason: "Room closed" };
  }

  return rejectProtocol(room, protocolVersion);
};

/** Admission decisions that read the current Room and open connections outside the plan. */
export const createRoomAdmission = (
  currentRoom: () => CurrentRoom,
  listOpen: () => readonly OpenConnection[],
  sender: (id: string) => { admission: Admission | null } | null
) => {
  const rejoining = new Set<string>();

  const checkConnection = (
    protocolVersion: number | null,
    connectingId?: string
  ) => {
    const rejection = rejectBeforeCapacity(currentRoom(), protocolVersion);

    if (rejection) {
      return { kind: "rejected", rejection } as const;
    }

    const others = listOpen().filter(({ id }) => id !== connectingId);
    let oldest: OpenConnection | null = null;
    let visitors = 0;

    for (const connection of others) {
      if (connection.admission === null) {
        visitors += 1;

        if (
          !rejoining.has(connection.id) &&
          (!oldest || connection.connectedAt < oldest.connectedAt)
        ) {
          oldest = connection;
        }
      }
    }

    if (others.length < MAX_CONNECTIONS && visitors < MAX_VISITORS) {
      return { kind: "accepted", closeVisitor: null } as const;
    }

    return oldest
      ? ({
          kind: "accepted",
          closeVisitor: { id: oldest.id, ...ROOM_BUSY },
        } as const)
      : ({ kind: "rejected", rejection: ROOM_BUSY } as const);
  };

  return {
    checkConnection,
    rejectProtocol: (protocolVersion: number | null) =>
      rejectProtocol(currentRoom(), protocolVersion),
    releaseRejoin: (id: string) => {
      rejoining.delete(id);
    },
    reserveRejoin: (id: string, token: string | null): token is string => {
      const room = currentRoom();

      if (
        room === null ||
        room === "unsupported" ||
        token === null ||
        !playerForToken(room, token)
      ) {
        return false;
      }

      rejoining.add(id);

      return true;
    },
    rejectSeatChange: (
      id: string,
      next: Admission | null,
      closing: boolean
    ) => {
      // WARNING: A synchronous connect can take the last Visitor slot while the Room saves.
      if (
        next === null &&
        !closing &&
        sender(id)?.admission &&
        listOpen().filter(({ admission }) => admission === null).length >=
          MAX_VISITORS
      ) {
        return ROOM_BUSY;
      }

      return null;
    },
  };
};
