import type { ActionCard, Card, HeldActionCard } from "./cards";

export type ActionResult =
  | {
      kind: "freeze" | "flipThree" | "gift";
      playerId: string;
      byId: string | null;
    }
  | { kind: "discard"; playerId: string };

export type DrawResult =
  | ActionResult
  | { kind: "kept" | "bust" | "held" | "choice" | "flipSeven" }
  | { kind: "saved"; secondChanceId: number };

export interface DrawEvent {
  type: "draw";
  card: Card;
  playerId: string;
  flip: { index: number; total: number } | null;
  result: DrawResult;
  hit?: true;
}

export type ActionDisposition =
  | { card: ActionCard; source: "held" | "choice"; result: ActionResult }
  | {
      card: HeldActionCard;
      source: "held";
      result: { kind: "assigned"; playerId: string };
    };

export type UnsequencedDealEvent =
  | DrawEvent
  | ({ type: "action" } & ActionDisposition)
  | { type: "reshuffle"; deckCount: number }
  | { type: "outOfCards" };

export type DealEvent = UnsequencedDealEvent & { seq: number };

/** How many Deal events each Room keeps for Deal playback. */
export const DEAL_HISTORY_LIMIT = 40;

export const recordDeal = (
  state: { dealSeq: number; dealHistory: DealEvent[] },
  event: UnsequencedDealEvent
) => {
  state.dealSeq += 1;
  state.dealHistory = [
    ...state.dealHistory,
    { ...event, seq: state.dealSeq },
  ].slice(-DEAL_HISTORY_LIMIT);
};
