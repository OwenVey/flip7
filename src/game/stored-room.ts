import { createGame } from "./engine";
import { listSeqsOf } from "./protocol";
import type { ListSeqs } from "./protocol";
import type { RoomTimers } from "./timers";

export const STORED_ROOM_FORMAT = 1;

/** What the Room saves between messages. */
export interface StoredRoom extends RoomTimers {
  code: string;
  format: number;
  /** Each player's last accepted move. */
  lastRequests: Partial<Record<string, string>>;
  /** Each list's sequence number at the last broadcast, so the next one sends only newer entries. */
  broadcastSeqs: ListSeqs;
  /** Each player's rejoin token, by player ID. */
  tokens: Partial<Record<string, string>>;
}

/** A connection bound to a player. */
export interface Seat {
  playerId: string;
  seatedAt: number;
  /** The last typing message the room relayed from this connection, or null before one and after a chat. */
  typing: { active: boolean; at: number } | null;
}

/** Admission follows the connection across Worker hibernation. */
export type Admission = Seat | { watchedAt: number };

export const isSeat = (admission: Admission | null): admission is Seat =>
  admission !== null && "playerId" in admission;

export const isSpectator = (
  admission: Admission | null
): admission is { watchedAt: number } =>
  admission !== null && "watchedAt" in admission;

export const admittedAt = (admission: Admission) =>
  isSeat(admission) ? admission.seatedAt : admission.watchedAt;

export const newStoredRoom = (code: string, now: number) => {
  const game = createGame();

  const room: StoredRoom = {
    botTurn: null,
    broadcastSeqs: listSeqsOf(game),
    code,
    format: STORED_ROOM_FORMAT,
    game,
    hostLeftAt: null,
    lastActiveAt: now,
    lastRequests: {},
    stall: null,
    tokens: {},
  };

  return room;
};
