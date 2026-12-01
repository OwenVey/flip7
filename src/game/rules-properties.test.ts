import {
  array,
  assert,
  asyncProperty,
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
  finishedRound,
  num,
  playerOf,
  plus,
  random,
  rig,
} from "../test/deal-game";
import { framesOf, memoryRoom } from "../test/room-adapters";
import {
  ADDITIVE_MODIFIER_VALUES,
  buildDeck,
  FLIP_SEVEN_BONUS,
  FLIP_SEVEN_COUNT,
  HIGHEST_NUMBER,
  shuffle,
} from "./cards";
import type { Card } from "./cards";
import type { ClientMessage } from "./client-message";
import { GameError, playMove } from "./engine";
import type { PlayMove } from "./moves";
import { PROTOCOL_VERSION } from "./protocol";

const RUNS = { numRuns: 100 };

const NUMBER_VALUES = Array.from(
  { length: HIGHEST_NUMBER + 1 },
  (_, value) => value
);

const MIN_DUPLICABLE_NUMBER = 2;

const DUPLICABLE_NUMBER_VALUES = NUMBER_VALUES.filter(
  (value) => value >= MIN_DUPLICABLE_NUMBER
);

const HAND_BEFORE_FLIP_SEVEN = FLIP_SEVEN_COUNT - 1;
const MAX_OTHER_HELD_NUMBERS = HAND_BEFORE_FLIP_SEVEN - 1;

const PLAYER_IDS = ["a", "b"];
const REQUEST_ID = "00000000-0000-4000-8000-000000000001";

const sortedIds = (cards: readonly Card[]) =>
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

  const randomValue = oneof(
    edge,
    float({ max: 1, maxExcluded: true, min: 0, noNaN: true })
  );

  it("returns a permutation of the deck for any random values in [0, 1)", () => {
    assert(
      property(array(randomValue, { minLength: 1 }), (values) => {
        const deck = buildDeck();
        const originalIds = sortedIds(deck);
        let call = 0;

        const fuzzed = () => {
          const value = values[call % values.length] ?? 0;
          call += 1;

          return value;
        };

        expect(sortedIds(shuffle(deck, fuzzed))).toStrictEqual(originalIds);
      }),
      RUNS
    );
  });
});

describe("moves", () => {
  const openingDraws = shuffledSubarray(NUMBER_VALUES, {
    maxLength: PLAYER_IDS.length,
    minLength: PLAYER_IDS.length,
  });

  const rejectedEngineCase = constantFrom(
    "outOfTurnHit",
    "outOfTurnStay",
    "chooseWithoutChoice",
    "stayEmptyHand",
    "moveAfterRoundOver"
  );

  it("rejects illegal engine moves without changing the game", () => {
    assert(
      property(
        openingDraws,
        rejectedEngineCase,
        constantFrom("a", "b"),
        constantFrom<PlayMove>(
          { type: "hit" },
          { type: "stay" },
          { targetId: "b", type: "choose" }
        ),
        (draws, scenario, actorId, roundOverMove) => {
          const state =
            scenario === "moveAfterRoundOver"
              ? finishedRound(PLAYER_IDS)
              : dealRound(
                  PLAYER_IDS,
                  draws.map((value) => num(value))
                );

          let actor = actorId;
          let move = roundOverMove;

          if (scenario === "outOfTurnHit") {
            actor = "b";
            move = { type: "hit" };
          } else if (scenario === "outOfTurnStay") {
            actor = "b";
            move = { type: "stay" };
          } else if (scenario === "chooseWithoutChoice") {
            move = { targetId: "b", type: "choose" };
          } else if (scenario === "stayEmptyHand") {
            playerOf(state, "a").hand = [];
            actor = "a";
            move = { type: "stay" };
          }

          const before = structuredClone(state);

          expect(() => {
            playMove(state, actor, move, random);
          }).toThrow(GameError);

          expect(state).toStrictEqual(before);
        }
      ),
      RUNS
    );
  });

  const rejectedRoomCommand = constantFrom<{
    phase: "lobby" | "playing";
    sender: "host" | "guest";
    command: ClientMessage;
  }>(
    {
      command: { requestId: REQUEST_ID, type: "hit" },
      phase: "lobby",
      sender: "host",
    },
    {
      command: { requestId: REQUEST_ID, type: "stay" },
      phase: "lobby",
      sender: "guest",
    },
    {
      command: { requestId: REQUEST_ID, type: "start" },
      phase: "lobby",
      sender: "guest",
    },
    {
      command: { requestId: REQUEST_ID, type: "nextRound" },
      phase: "lobby",
      sender: "host",
    },
    {
      command: { requestId: REQUEST_ID, type: "hit" },
      phase: "playing",
      sender: "guest",
    },
    {
      command: { requestId: REQUEST_ID, type: "stay" },
      phase: "playing",
      sender: "guest",
    },
    {
      command: { requestId: REQUEST_ID, targetId: "missing", type: "choose" },
      phase: "playing",
      sender: "host",
    },
    {
      command: { requestId: REQUEST_ID, type: "nextRound" },
      phase: "playing",
      sender: "host",
    }
  );

  it("rejects illegal Room commands without changing stored state", async () => {
    await assert(
      asyncProperty(rejectedRoomCommand, async ({ command, phase, sender }) => {
        let nextId = 0;

        const { net, room, store } = memoryRoom({
          newId: () => {
            nextId += 1;

            return `id-${nextId}`;
          },
          now: () => 1_000_000,
          random,
          report: () => {},
        });

        await room().load();
        await room().create("ABCDE");

        const hostSocket = net.open("c1");
        const guestSocket = net.open("c2");
        room().connect("c1", PROTOCOL_VERSION);
        room().connect("c2", PROTOCOL_VERSION);

        await room().receive(
          "c1",
          JSON.stringify({ name: "Ada", token: null, type: "join" })
        );
        await room().receive(
          "c2",
          JSON.stringify({ name: "Ben", token: null, type: "join" })
        );

        if (phase === "playing") {
          await room().receive("c1", JSON.stringify({ type: "start" }));
        }

        const before = store.record();
        const socket = sender === "host" ? hostSocket : guestSocket;
        const previousFrames = framesOf(socket).length;

        await room().receive(socket.id, JSON.stringify(command));

        const replies = framesOf(socket).slice(previousFrames);

        expect(replies).toContainEqual(
          expect.objectContaining({
            requestId: REQUEST_ID,
            type: "rejected",
          })
        );
        expect(store.record()).toStrictEqual(before);
      }),
      { numRuns: 30 }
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

const modifierCards = ({
  additive,
  doubled,
}: {
  additive: number[];
  doubled: boolean;
}) => [...additive.map((value) => plus(value)), ...(doubled ? [double()] : [])];

describe("busting and Flip 7", () => {
  const modifiers = record({
    additive: subarray([...ADDITIVE_MODIFIER_VALUES]),
    doubled: boolean(),
  });

  it("a duplicate Number without Second Chance always busts and scores zero", () => {
    assert(
      property(
        constantFrom(...DUPLICABLE_NUMBER_VALUES),
        subarray(NUMBER_VALUES, { maxLength: MAX_OTHER_HELD_NUMBERS }),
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
        shuffledSubarray(NUMBER_VALUES, {
          maxLength: FLIP_SEVEN_COUNT,
          minLength: FLIP_SEVEN_COUNT,
        }),
        modifiers,
        (values, extras) => {
          const { ada, ben, state } = adaToHit([
            ...values
              .slice(0, HAND_BEFORE_FLIP_SEVEN)
              .map((value) => num(value)),
            ...modifierCards(extras),
          ]);

          rig(state, [num(values[HAND_BEFORE_FLIP_SEVEN] ?? 0)]);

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
