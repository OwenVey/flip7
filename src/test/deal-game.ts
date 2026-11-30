import type { Card } from "../game/cards";
import { addPlayer, createGame, nextRound, startGame } from "../game/engine";
import type { GameState } from "../game/engine";
import { toRoomView } from "../game/protocol";

/** Fixed randomness, so engine moves in a test play out the same every run. */
export const random = () => 0.5;

let nextCardId = 1000;

export const cardId = () => {
  nextCardId += 1;

  return nextCardId;
};

export const num = (value: number) =>
  ({ id: cardId(), kind: "number", value }) satisfies Card;

export const plus = (value: number) =>
  ({ id: cardId(), kind: "modifier", value }) satisfies Card;

export const double = () => ({ id: cardId(), kind: "double" }) satisfies Card;
export const freeze = () => ({ id: cardId(), kind: "freeze" }) satisfies Card;

export const flipThree = () =>
  ({ id: cardId(), kind: "flipThree" }) satisfies Card;

export const secondChance = () =>
  ({ id: cardId(), kind: "secondChance" }) satisfies Card;

export const playerOf = (state: GameState, playerId: string) => {
  const found = state.players.find(({ id }) => id === playerId);

  if (found === undefined) {
    throw new Error(`No player ${playerId}`);
  }

  return found;
};

export const rig = (state: GameState, draws: readonly Card[]) => {
  state.deck = [...draws].toReversed();
};

/**
 * A game between rounds with an empty discard pile and log, dealt next by the
 * second-to-last player. Each player is named after their ID unless `names`
 * gives a name.
 */
export const finishedRound = (
  ids: readonly string[],
  names: Partial<Record<string, string>> = {}
) => {
  const state = createGame();

  for (const id of ids) {
    addPlayer(state, id, names[id] ?? id, 1);
  }

  startGame(state, "a", random);
  state.phase = "roundOver";
  state.round = 0;
  state.dealerIndex = ids.length - 2;
  state.discard = [];
  state.log = [];

  return state;
};

export const dealRound = (
  ids: readonly string[],
  draws: readonly Card[],
  names?: Partial<Record<string, string>>
) => {
  const state = finishedRound(ids, names);
  rig(state, draws);
  nextRound(state, "a", random);

  return state;
};

/** The room a browser receives for `game`, detached from later engine moves. */
export const view = (game: GameState) =>
  structuredClone(toRoomView("ABCDE", game));

/** Ada and Ben in round 1, with Ada on her first turn and a known deck. */
export const gameAtFirstTurn = () => {
  const game = createGame();
  addPlayer(game, "a", "Ada", 1);
  addPlayer(game, "b", "Ben", 1);
  startGame(game, "a", random);
  game.phase = "roundOver";
  game.round = 0;
  game.dealerIndex = 0;
  game.discard = [];
  game.deck = [
    { id: 1002, kind: "number", value: 3 },
    { id: 1001, kind: "number", value: 5 },
  ];
  nextRound(game, "a", random);

  return game;
};
