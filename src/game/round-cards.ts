import { countUniqueNumberCards, FLIP_SEVEN_COUNT, shuffle } from "./cards";
import type { Card, NumberCard, Random, ScoreModifierCard } from "./cards";
import { recordDeal } from "./deal-events";
import type { DrawResult } from "./deal-events";
import type { GameState } from "./engine";
import { named } from "./game-events";
import { recordGameEvent } from "./game-log";
import type { Player } from "./player";

const removeCard = (player: Player, card: Card) => {
  player.hand = player.hand.filter((held) => held.id !== card.id);
};

export const drawCard = (state: GameState, random: Random) => {
  if (state.deck.length === 0 && state.discard.length > 0) {
    state.deck = shuffle(state.discard, random);
    state.discard = [];
    recordDeal(state, { deckCount: state.deck.length, type: "reshuffle" });
    recordGameEvent(state, { type: "deckReshuffled" });
  }

  const card = state.deck.pop();

  if (card) {
    state.drawSeq += 1;
  } else if (!state.outOfCards) {
    state.outOfCards = true;
    recordDeal(state, { type: "outOfCards" });
    recordGameEvent(state, { type: "outOfCards" });
  }

  return card;
};

const placeNumberCard = (
  state: GameState,
  player: Player,
  card: NumberCard
) => {
  const duplicate = player.hand.some(
    (held) => held.kind === "number" && held.value === card.value
  );

  if (!duplicate) {
    player.hand.push(card);

    if (countUniqueNumberCards(player.hand) >= FLIP_SEVEN_COUNT) {
      player.status = "flipSeven";
      recordGameEvent(state, { player: named(player), type: "flipSeven" });

      return { kind: "flipSeven" } satisfies DrawResult;
    }

    return { kind: "kept" } satisfies DrawResult;
  }

  const chance = player.hand.find((held) => held.kind === "secondChance");

  if (chance) {
    removeCard(player, chance);
    state.discard.push(chance, card);
    recordGameEvent(state, {
      card: card.value,
      player: named(player),
      type: "secondChanceUsed",
    });

    return { kind: "saved", secondChanceId: chance.id } satisfies DrawResult;
  }

  player.status = "busted";
  player.bustCard = card;
  recordGameEvent(state, {
    card: card.value,
    player: named(player),
    type: "busted",
  });

  return { kind: "bust" } satisfies DrawResult;
};

export const placeNumberOrModifier = (
  state: GameState,
  player: Player,
  card: NumberCard | ScoreModifierCard
) => {
  if (card.kind === "number") {
    return placeNumberCard(state, player, card);
  }

  player.hand.push(card);

  return { kind: "kept" } satisfies DrawResult;
};
