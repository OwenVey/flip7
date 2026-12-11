import { calculateRoundScore } from "./cards";
import type { Card, RoundScore } from "./cards";

export const ROUND_STATUSES = [
  "out",
  "active",
  "stayed",
  "frozen",
  "busted",
  "flipSeven",
] as const;

export type RoundStatus = (typeof ROUND_STATUSES)[number];

export interface Player {
  id: string;
  name: string;
  score: number;
  /** Bots are always connected. */
  connected: boolean;
  /** Set on players the room plays itself. */
  bot: boolean;
  /** The avatar a person picked, or null for a bot. */
  avatar: number | null;
  status: RoundStatus;
  hand: Card[];
  bustCard: Card | null;
  lastRound: RoundScore | null;
}

export const isOnlineHuman = (player: Pick<Player, "bot" | "connected">) =>
  player.connected && !player.bot;

/** A nonparticipant has no result. A bust scores zero even with cards still on the table. */
export const playerRoundScore = ({
  hand,
  status,
}: Pick<Player, "hand" | "status">) =>
  status === "out"
    ? null
    : calculateRoundScore(status === "busted" ? [] : hand);
