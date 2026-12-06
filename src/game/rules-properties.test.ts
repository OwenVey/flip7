import {
  array,
  assert,
  asyncProperty,
  boolean,
  constantFrom,
  constant,
  double as float,
  integer,
  nat,
  oneof,
  property,
  record,
  shuffledSubarray,
  subarray,
} from "fast-check";
import { describe, expect, it } from "vite-plus/test";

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
import {
  addPlayer,
  backToLobby,
  configure,
  createGame,
  evict,
  GameError,
  nextRound,
  playMove,
  startGame,
} from "./engine";
import type { GameState } from "./engine";
import type { GameEvent } from "./game-events";
import { availableMoves, MIN_PLAYERS, rejectMove } from "./moves";
import type { Move, PlayMove } from "./moves";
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

const cycling = (values: readonly number[]) => {
  let call = 0;

  return () => {
    const value = values[call % values.length] ?? 0;
    call += 1;

    return value;
  };
};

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

        expect(sortedIds(shuffle(deck, cycling(values)))).toStrictEqual(
          originalIds
        );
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
            playMove(state, actor, { ...move, moveSeq: state.moveSeq }, random);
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
      command: { moveSeq: 0, requestId: REQUEST_ID, type: "hit" },
      phase: "lobby",
      sender: "host",
    },
    {
      command: { moveSeq: 0, requestId: REQUEST_ID, type: "stay" },
      phase: "lobby",
      sender: "guest",
    },
    {
      command: { moveSeq: 0, requestId: REQUEST_ID, type: "start" },
      phase: "lobby",
      sender: "guest",
    },
    {
      command: { moveSeq: 0, requestId: REQUEST_ID, type: "nextRound" },
      phase: "lobby",
      sender: "host",
    },
    {
      command: { moveSeq: 0, requestId: REQUEST_ID, type: "hit" },
      phase: "playing",
      sender: "guest",
    },
    {
      command: { moveSeq: 0, requestId: REQUEST_ID, type: "stay" },
      phase: "playing",
      sender: "guest",
    },
    {
      command: {
        moveSeq: 0,
        requestId: REQUEST_ID,
        targetId: "missing",
        type: "choose",
      },
      phase: "playing",
      sender: "host",
    },
    {
      command: { moveSeq: 0, requestId: REQUEST_ID, type: "nextRound" },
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

        const hostSocket = net.open("c1", 1_000_000);
        const guestSocket = net.open("c2", 1_000_000);
        await room().connect("c1", PROTOCOL_VERSION);
        await room().connect("c2", PROTOCOL_VERSION);

        await room().receive(
          "c1",
          JSON.stringify({
            name: "Ada",
            token: crypto.randomUUID(),
            type: "join",
          })
        );
        await room().receive(
          "c2",
          JSON.stringify({
            name: "Ben",
            token: crypto.randomUUID(),
            type: "join",
          })
        );

        if (phase === "playing") {
          await room().receive(
            "c1",
            JSON.stringify({ moveSeq: 0, type: "start" })
          );
        }

        const before = store.record();
        const socket = sender === "host" ? hostSocket : guestSocket;
        const previousFrames = framesOf(socket).length;

        const moveSeq = before?.game.moveSeq ?? 0;

        const current =
          "moveSeq" in command ? { ...command, moveSeq } : command;

        expect(before?.game.phase).toBe(phase);

        await room().receive(socket.id, JSON.stringify(current));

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

          playMove(state, "a", { moveSeq: state.moveSeq, type: "hit" }, random);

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

          playMove(state, "a", { moveSeq: state.moveSeq, type: "hit" }, random);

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

const randomValue = float({ max: 1, maxExcluded: true, min: 0, noNaN: true });

const everyCardId = (state: GameState) => {
  const { assignment, choice } = state;
  const choiceOutsideAssignment = assignment ? null : choice;

  const cards = [
    ...state.deck,
    ...state.discard,
    ...state.evictedCards,
    ...state.players.flatMap(({ bustCard, hand }) => [
      ...hand,
      ...(bustCard ? [bustCard] : []),
    ]),
    ...(choiceOutsideAssignment ? [choiceOutsideAssignment.card] : []),
    ...state.flipSequences.flatMap(({ card, deferred }) => [card, ...deferred]),
    ...state.actionQueue.map(({ card }) => card),
    ...(assignment
      ? [...assignment.cards, ...assignment.assigned.map(({ card }) => card)]
      : []),
  ];

  return sortedIds(cards);
};

const COVERAGE = [
  "nextRound",
  "backToLobbyAfterGameOver",
  "abandonedMidRound",
  "evictedMidRound",
  "flipThree",
  "freeze",
  "secondChance",
] as const;

type Coverage = (typeof COVERAGE)[number];

const COVERING_EVENTS = new Map<GameEvent["type"], Coverage>([
  ["flipThreeStarted", "flipThree"],
  ["frozen", "freeze"],
  ["secondChanceGiven", "secondChance"],
  ["secondChanceUsed", "secondChance"],
]);

const MAX_TABLE_PLAYERS = 5;
const STAY_CADENCE = 4;
const SHORT_TARGET_SCORE = 100;
const MIN_TABLE_STEPS = 100;
const MAX_TABLE_STEPS = 600;

interface TableStep {
  kind: "play" | "evict" | "join";
  pick: number;
}

const tableStep = oneof(
  { arbitrary: constant<TableStep["kind"]>("play"), weight: 60 },
  { arbitrary: constant<TableStep["kind"]>("evict"), weight: 2 },
  { arbitrary: constant<TableStep["kind"]>("join"), weight: 1 }
).chain((kind) => record({ kind: constant(kind), pick: nat() }));

const legalMovesTable = (
  state: GameState,
  rng: () => number,
  cover: (label: Coverage) => void
) => {
  let joined = 0;

  const legal = (playerId: string, move: Move) =>
    rejectMove(state, playerId, move) === null;

  const join = () => {
    joined += 1;
    addPlayer(state, `p${joined}`, `Player ${joined}`, 1);
  };

  const evictPlayer = (pick: number) => {
    const player = state.players[pick % state.players.length];

    if (!player) {
      return;
    }

    const host = state.hostId;
    const kick = { playerId: player.id, type: "kick" } as const;
    const before = { count: state.players.length, phase: state.phase };

    evict(
      state,
      player.id,
      host !== null && legal(host, kick)
        ? { by: host, how: "kicked" }
        : { how: "left" },
      rng
    );

    if (before.phase !== "playing") {
      return;
    }

    if (before.count > MIN_PLAYERS && state.phase === "playing") {
      cover("evictedMidRound");
    } else if (state.phase === "lobby") {
      cover("abandonedMidRound");
    }
  };

  const play = (pick: number) => {
    const waiting = availableMoves(state, state.hostId).waitingOn;

    if (!waiting) {
      return;
    }

    const { choice, turn } = availableMoves(state, waiting.playerId);
    let move: PlayMove | null = null;

    if (choice) {
      const targetId = choice.targets[pick % choice.targets.length];
      move = targetId === undefined ? null : { targetId, type: "choose" };
    } else if (turn) {
      move =
        turn.canStay && pick % STAY_CADENCE === 0
          ? { type: "stay" }
          : { type: "hit" };
    }

    if (move === null || !legal(waiting.playerId, move)) {
      throw new Error(`No legal move for ${waiting.playerId}`);
    }

    playMove(state, waiting.playerId, { ...move, moveSeq: state.moveSeq }, rng);
  };

  const hostMove = () => {
    const { hostId } = state;

    if (hostId === null || state.players.length < MIN_PLAYERS) {
      join();
    } else if (legal(hostId, { type: "nextRound" })) {
      nextRound(state, hostId, rng);
      cover("nextRound");
    } else if (legal(hostId, { type: "lobby" })) {
      backToLobby(state, hostId);
      cover("backToLobbyAfterGameOver");
    } else if (legal(hostId, { type: "start" })) {
      configure(state, hostId, { targetScore: SHORT_TARGET_SCORE });
      startGame(state, hostId, rng);
    }
  };

  const setup = (playerCount: number) => {
    for (let count = 0; count < playerCount; count += 1) {
      join();
    }

    hostMove();
  };

  const take = ({ kind, pick }: TableStep) => {
    if (kind === "evict" && state.players.length > 0) {
      evictPlayer(pick);
    } else if (kind === "join" && state.players.length < MAX_TABLE_PLAYERS) {
      join();
    } else if (state.phase === "playing") {
      play(pick);
    } else {
      hostMove();
    }
  };

  return { setup, take };
};

describe("card conservation", () => {
  it("keeps every card in exactly one place after any sequence of legal moves", () => {
    const covered = new Set<Coverage>();
    const deckIds = sortedIds(buildDeck());

    const cover = (label: Coverage) => {
      covered.add(label);
    };

    assert(
      property(
        array(randomValue, { minLength: 1 }),
        integer({ max: MAX_TABLE_PLAYERS, min: MIN_PLAYERS }),
        array(tableStep, {
          maxLength: MAX_TABLE_STEPS,
          minLength: MIN_TABLE_STEPS,
        }),
        (randomValues, playerCount, steps) => {
          const state = createGame();
          const table = legalMovesTable(state, cycling(randomValues), cover);
          table.setup(playerCount);
          expect(everyCardId(state)).toStrictEqual(deckIds);

          for (const step of steps) {
            const { logSeq } = state;
            table.take(step);

            for (const entry of state.log) {
              const label =
                entry.id > logSeq && "event" in entry
                  ? COVERING_EVENTS.get(entry.event.type)
                  : undefined;

              if (label) {
                cover(label);
              }
            }

            expect(everyCardId(state)).toStrictEqual(deckIds);
          }
        }
      ),
      RUNS
    );

    expect([...covered].toSorted()).toStrictEqual([...COVERAGE].toSorted());
  });
});
