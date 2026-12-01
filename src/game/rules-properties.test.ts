import {
  array,
  assert,
  boolean,
  constant,
  constantFrom,
  double as float,
  integer,
  nat,
  oneof,
  option,
  property,
  record,
  shuffledSubarray,
  subarray,
  uniqueArray,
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
import { GameError, nextRound, playFor, playMove } from "./engine";
import type { GameState } from "./engine";
import { rejectMove } from "./moves";
import type { Move } from "./moves";

const RUNS = { numRuns: 100 };

const NUMBER_VALUES = Array.from(
  { length: HIGHEST_NUMBER + 1 },
  (_, value) => value
);

const SEATS = ["a", "b", "c", "d", "e"];
const STRANGER = "stranger";
const PLAY_TYPES = ["hit", "stay", "choose", "nextRound"] as const;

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
        let call = 0;

        const fuzzed = () => {
          const value = values[call % values.length] ?? 0;
          call += 1;

          return value;
        };

        expect(ids(shuffle(deck, fuzzed))).toStrictEqual(ids(deck));
      }),
      RUNS
    );
  });
});

interface Attempt {
  actor: number;
  forOther: number | null;
  target: number;
  type: (typeof PLAY_TYPES)[number];
}

const toMove = (attempt: Attempt, names: readonly string[]) => {
  if (attempt.type === "nextRound") {
    return { type: "nextRound" } satisfies Move;
  }

  const forId = attempt.forOther === null ? undefined : names[attempt.forOther];

  const played =
    attempt.type === "choose"
      ? {
          targetId: names[attempt.target] ?? STRANGER,
          type: "choose" as const,
        }
      : { type: attempt.type };

  return { ...played, forId } satisfies Move;
};

const play = (state: GameState, actorId: string, move: Move) => {
  if (move.type === "nextRound") {
    nextRound(state, actorId, random);

    return;
  }

  if (move.type !== "hit" && move.type !== "stay" && move.type !== "choose") {
    throw new Error(`Unexpected move ${move.type}`);
  }

  const { forId, ...played } = move;

  if (forId === undefined || forId === actorId) {
    playMove(state, actorId, played, random);
  } else {
    playFor(state, actorId, forId, played, random);
  }
};

const tryPlay = (state: GameState, actorId: string, move: Move) => {
  try {
    play(state, actorId, move);

    return "played";
  } catch (error) {
    if (error instanceof GameError) {
      return "rejected";
    }

    throw error;
  }
};

const attempts = (count: number) =>
  array(
    record({
      actor: nat({ max: count }),
      forOther: option(nat({ max: count })),
      target: nat({ max: count }),
      type: constantFrom(...PLAY_TYPES),
    }),
    { maxLength: 60 }
  );

const table = integer({ max: SEATS.length, min: 2 }).chain((count) =>
  record({
    attempts: attempts(count),
    count: constant(count),
    deck: shuffledSubarray(buildDeck(), { maxLength: 94, minLength: 94 }),
  })
);

describe("moves", () => {
  it("a rejected move leaves the game untouched, and an allowed one goes through", () => {
    assert(
      property(table, ({ attempts: tries, count, deck }) => {
        const seats = SEATS.slice(0, count);
        const names = [...seats, STRANGER];
        const state = dealRound(seats, deck);

        for (const attempt of tries) {
          const actorId = names[attempt.actor] ?? STRANGER;
          const move = toMove(attempt, names);
          const allowed = rejectMove(state, actorId, move) === null;
          const before = structuredClone(state);
          const result = tryPlay(state, actorId, move);

          expect(result).toBe(allowed ? "played" : "rejected");
          expect(result === "rejected" ? state : before).toStrictEqual(before);
        }
      }),
      RUNS
    );
  });
});

const adaToHit = (hand: Card[]) => {
  const state = dealRound(["a", "b"], [num(0), num(HIGHEST_NUMBER)]);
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
        uniqueArray(constantFrom(...NUMBER_VALUES), {
          maxLength: 6,
          minLength: 1,
        }),
        nat(),
        modifiers,
        (held, pick, extras) => {
          const duplicate = held[pick % held.length] ?? 0;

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
