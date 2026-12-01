import {
  array,
  assert,
  boolean,
  constantFrom,
  double as float,
  oneof,
  property,
  record,
  shuffledSubarray,
  subarray,
} from "fast-check";
import { describe, expect, it } from "vitest";

import {
  dealRound,
  double,
  num,
  playerOf,
  plus,
  random,
  rig,
} from "../test/deal-game";
import {
  ADDITIVE_MODIFIER_VALUES,
  buildDeck,
  FLIP_SEVEN_BONUS,
  HIGHEST_NUMBER,
  shuffle,
} from "./cards";
import type { Card } from "./cards";
import { GameError, playMove } from "./engine";

const RUNS = { numRuns: 100 };

const NUMBER_VALUES = Array.from(
  { length: HIGHEST_NUMBER + 1 },
  (_, value) => value
);

const PLAYER_IDS = ["a", "b"];

const ids = (cards: readonly Card[]) =>
  cards.map(({ id }) => id).toSorted((left, right) => left - right);

const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0);

describe(shuffle, () => {
  const edge = constantFrom(
    0,
    Number.MIN_VALUE,
    1 - Number.EPSILON,
    1 - Number.EPSILON / 2
  );

  const draw = oneof(
    edge,
    float({ max: 1, maxExcluded: true, min: 0, noNaN: true })
  );

  it("returns a permutation of the deck for any random values in [0, 1)", () => {
    assert(
      property(array(draw, { minLength: 1 }), (values) => {
        const deck = buildDeck();
        const originalIds = ids(deck);
        let call = 0;

        const fuzzed = () => {
          const value = values[call % values.length] ?? 0;
          call += 1;

          return value;
        };

        expect(ids(shuffle(deck, fuzzed))).toStrictEqual(originalIds);
      }),
      RUNS
    );
  });
});

describe("moves", () => {
  it("rejects an out-of-turn move without changing the game", () => {
    assert(
      property(
        shuffledSubarray(NUMBER_VALUES, { maxLength: 3, minLength: 3 }),
        constantFrom("hit", "stay"),
        (draws, type) => {
          const state = dealRound(
            PLAYER_IDS,
            draws.map((value) => num(value))
          );

          const before = structuredClone(state);

          expect(() => {
            playMove(state, "b", { type }, random);
          }).toThrow(GameError);

          expect(state).toStrictEqual(before);
        }
      ),
      RUNS
    );
  });
});

const adaToHit = (hand: Card[]) => {
  const state = dealRound(PLAYER_IDS, [num(0), num(HIGHEST_NUMBER)]);
  const ada = playerOf(state, "a");
  const ben = playerOf(state, "b");

  expect(state.turnId).toBe("a");

  ada.hand = hand;
  ben.status = "stayed";

  return { ada, ben, state };
};

const modifiers = record({
  additive: subarray([...ADDITIVE_MODIFIER_VALUES]),
  doubled: boolean(),
});

const modifierCards = ({
  additive,
  doubled,
}: {
  additive: number[];
  doubled: boolean;
}) => [...additive.map((value) => plus(value)), ...(doubled ? [double()] : [])];

describe("busting and Flip 7", () => {
  it("a duplicate Number without Second Chance always busts and scores zero", () => {
    assert(
      property(
        constantFrom(...NUMBER_VALUES.slice(2)),
        subarray(NUMBER_VALUES, { maxLength: 5 }),
        modifiers,
        (duplicate, others, extras) => {
          const held = [
            duplicate,
            ...others.filter((value) => value !== duplicate),
          ];

          const { ada, state } = adaToHit([
            ...held.map((value) => num(value)),
            ...modifierCards(extras),
          ]);

          const drawn = num(duplicate);
          rig(state, [drawn]);
          const before = ada.score;

          playMove(state, "a", { type: "hit" }, random);

          expect(ada.status).toBe("busted");
          expect(ada.bustCard).toStrictEqual(drawn);
          expect(state.phase).toBe("roundOver");
          expect(ada.lastRound?.total).toBe(0);
          expect(ada.score).toBe(before);
        }
      ),
      RUNS
    );
  });

  it("a seventh distinct Number always ends the round with the Flip 7 bonus", () => {
    assert(
      property(
        shuffledSubarray(NUMBER_VALUES, { maxLength: 7, minLength: 7 }),
        modifiers,
        (values, extras) => {
          const { ada, ben, state } = adaToHit([
            ...values.slice(0, 6).map((value) => num(value)),
            ...modifierCards(extras),
          ]);

          rig(state, [num(values[6] ?? 0)]);

          const expected =
            sum(values) * (extras.doubled ? 2 : 1) +
            sum(extras.additive) +
            FLIP_SEVEN_BONUS;

          playMove(state, "a", { type: "hit" }, random);

          expect(state.phase).toBe("roundOver");
          expect(ada.lastRound).toMatchObject({
            flipSeven: true,
            total: expected,
          });
          expect(ben.lastRound).toMatchObject({
            flipSeven: false,
            total: HIGHEST_NUMBER,
          });
        }
      ),
      RUNS
    );
  });
});
