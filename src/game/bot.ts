import { buildDeck, countUniqueNumberCards, uniqueNumberValues } from "./cards";
import type { Card } from "./cards";
import type { ActionCardChoice, Player, RoundStatus } from "./engine";
import { canStay } from "./moves";
import type { PlayMove } from "./moves";
import { playerRoundScore } from "./player";

const BOT_RISK = 0.3;

const BOT_CATCH_UP_RISK = 0.4;

/** How far behind the leader a bot must be to play catch-up. */
export const BOT_CATCH_UP_GAP = 50;

const BOT_LATE_GAME_FRACTION = 0.75;

const CATCH_UP_STATUSES = new Set<RoundStatus>(["active", "stayed", "frozen"]);

const countNumberCopies = (cards: readonly Card[]) => {
  const copies = new Map<number, number>();

  for (const card of cards) {
    if (card.kind === "number") {
      copies.set(card.value, (copies.get(card.value) ?? 0) + 1);
    }
  }

  return copies;
};

const standardDeck = buildDeck();
const NUMBER_COPIES = countNumberCopies(standardDeck);
const DECK_SIZE = standardDeck.length;

type BotPlayer = Pick<Player, "bustCard" | "hand" | "id" | "score" | "status">;

/**
 * The public table a bot decides from: what every player can see in the room
 * view. It never reads the deck or the discard pile.
 */
export interface BotView {
  choice: ActionCardChoice | null;
  players: readonly BotPlayer[];
  targetScore: number;
}

const visibleCards = (view: BotView) =>
  view.players.flatMap((player) =>
    player.bustCard ? [...player.hand, player.bustCard] : player.hand
  );

/**
 * The chance that the next card duplicates a Number card in `hand`, counting
 * only the cards that aren't face up on the table.
 */
export const bustChance = (view: BotView, hand: readonly Card[]) => {
  const visible = visibleCards(view);
  const seen = countNumberCopies(visible);

  let danger = 0;

  for (const value of uniqueNumberValues(hand)) {
    danger += Math.max(
      0,
      (NUMBER_COPIES.get(value) ?? 0) - (seen.get(value) ?? 0)
    );
  }

  const unseen = Math.max(1, DECK_SIZE - visible.length);

  return Math.min(1, danger / unseen);
};

const standing = (player: BotPlayer) =>
  player.score + (playerRoundScore(player)?.total ?? 0);

const acceptedRisk = (targetScore: number, total: number, leader: number) =>
  leader - total >= BOT_CATCH_UP_GAP &&
  leader >= targetScore * BOT_LATE_GAME_FRACTION
    ? BOT_CATCH_UP_RISK
    : BOT_RISK;

const HIT = { type: "hit" } satisfies PlayMove;
const STAY = { type: "stay" } satisfies PlayMove;

const decideTurn = (view: BotView, bot: BotPlayer) => {
  if (!canStay(bot)) {
    return HIT;
  }

  const total = standing(bot);
  let bestOpponent = -Infinity;
  let leader = total;

  for (const player of view.players) {
    if (player.id === bot.id) {
      continue;
    }

    const points = standing(player);
    bestOpponent = Math.max(bestOpponent, points);
    leader = Math.max(
      leader,
      CATCH_UP_STATUSES.has(player.status) ? points : player.score
    );
  }

  if (total >= view.targetScore && total > bestOpponent) {
    return STAY;
  }

  if (bot.hand.some((card) => card.kind === "secondChance")) {
    return HIT;
  }

  return bustChance(view, bot.hand) <
    acceptedRisk(view.targetScore, total, leader)
    ? HIT
    : STAY;
};

const pickBest = (
  candidates: readonly BotPlayer[],
  score: (player: BotPlayer) => number
) => {
  let best: BotPlayer | undefined;
  let bestScore = -Infinity;

  for (const candidate of candidates) {
    const points = score(candidate);

    if (points > bestScore) {
      bestScore = points;
      best = candidate;
    }
  }

  return best;
};

const choiceAppeal = (
  view: BotView,
  kind: ActionCardChoice["card"]["kind"]
) => {
  if (kind === "freeze") {
    return standing;
  }

  if (kind === "flipThree") {
    return (player: BotPlayer) =>
      bustChance(view, player.hand) * 1000 +
      countUniqueNumberCards(player.hand) +
      standing(player) / 1000;
  }

  return (player: BotPlayer) => -standing(player);
};

const decideChoice = (
  view: BotView,
  bot: BotPlayer,
  choice: ActionCardChoice
) => {
  const options = choice.options.flatMap((id) => {
    const player = view.players.find((candidate) => candidate.id === id);

    return player ? [player] : [];
  });

  const others = options.filter((player) => player.id !== bot.id);

  const target = pickBest(
    others.length > 0 ? others : options,
    choiceAppeal(view, choice.card.kind)
  );

  return target
    ? ({ targetId: target.id, type: "choose" } satisfies PlayMove)
    : null;
};

/**
 * The move a bot makes when the game is waiting on it: a choice when it owes
 * one, otherwise Hit or Stay.
 */
export const decideBotMove = (view: BotView, botId: string) => {
  const bot = view.players.find((player) => player.id === botId);

  if (!bot) {
    return null;
  }

  if (view.choice) {
    return view.choice.chooserId === botId
      ? decideChoice(view, bot, view.choice)
      : null;
  }

  return decideTurn(view, bot);
};
