import { describe, expect, it } from "vite-plus/test";

import {
  double,
  finishedRound,
  flipThree,
  freeze,
  num,
  playerOf as seat,
  plus,
  random,
  rig,
  secondChance,
} from "../test/deal-game";
import {
  buildDeck,
  calculateRoundScore,
  countUniqueNumberCards,
} from "./cards";
import type { Card } from "./cards";
import { choose, GameError, hit, nextRound, stay } from "./engine";
import type { GameState } from "./engine";
import { availableMoves } from "./moves";

const ids = (cards: readonly Card[]) => cards.map(({ id }) => id);
const byNumber = (left: number, right: number) => left - right;
const sortedIds = (cards: readonly Card[]) => ids(cards).toSorted(byNumber);

const betweenRounds = (names: string[]) => {
  const state = finishedRound(names);

  for (const player of state.players) {
    player.hand = [];
    player.score = 0;
  }

  return state;
};

const deal = (names: string[], draws: readonly Card[]) => {
  const state = betweenRounds(names);
  rig(state, draws);
  nextRound(state, "a", random);
  state.discard = [];

  return state;
};

const canStay = (state: GameState, playerId: string) =>
  availableMoves(state, playerId).turn?.canStay ?? null;

const scores = (state: GameState) =>
  Object.fromEntries(state.players.map(({ id, score }) => [id, score]));

const snapshot = (state: GameState) => ({
  choice: state.choice && {
    cardId: state.choice.card.id,
    chooserId: state.choice.chooserId,
    options: state.choice.options,
  },
  deck: ids(state.deck),
  discard: ids(state.discard),
  phase: state.phase,
  players: Object.fromEntries(
    state.players.map((player) => [
      player.id,
      {
        hand: ids(player.hand),
        score: player.score,
        status: player.status,
      },
    ])
  ),
  turnId: state.turnId,
});

describe("1. deck and card identity", () => {
  it("has 94 uniquely identified cards in the 3.1 composition", () => {
    const deck = buildDeck();
    const counts: Record<string, number> = {};

    for (const each of deck) {
      const key =
        each.kind === "number" || each.kind === "modifier"
          ? `${each.kind}:${each.value}`
          : each.kind;

      counts[key] = (counts[key] ?? 0) + 1;
    }

    const numbers = Object.fromEntries(
      Array.from({ length: 13 }, (_, value) => [
        `number:${value}`,
        Math.max(value, 1),
      ])
    );

    expect(deck).toHaveLength(94);
    expect(new Set(ids(deck)).size).toBe(94);
    expect(counts).toStrictEqual({
      ...numbers,
      "modifier:10": 1,
      "modifier:2": 1,
      "modifier:4": 1,
      "modifier:6": 1,
      "modifier:8": 1,
      double: 1,
      flipThree: 3,
      freeze: 3,
      secondChance: 3,
    });
  });
});

describe("2. opening deal", () => {
  it("A's opening Flip Three on B: B gets Hit or Stay at B's slot instead of a compulsory card", () => {
    const opener = flipThree();
    const flips = [num(1), num(2), num(3)];
    const bHit = num(9);
    const cCard = num(4);
    const next = num(11);
    const state = deal(["a", "b", "c"], [opener, ...flips, bHit, cCard, next]);

    choose(state, "a", "b", random);

    expect(snapshot(state)).toMatchObject({
      deck: [next.id, cCard.id, bHit.id],
      players: { b: { hand: ids(flips) }, c: { hand: [] } },
      turnId: "b",
    });
    expect(canStay(state, "b")).toBeTruthy();

    hit(state, "b", random);

    expect(snapshot(state)).toMatchObject({
      deck: [next.id],
      players: {
        b: { hand: [...ids(flips), bHit.id] },
        c: { hand: [cCard.id] },
      },
      turnId: "a",
    });
  });

  it("A gives away the opening Freeze: A stays active, gets no replacement, and can't Stay", () => {
    const opener = freeze();
    const next = num(11);
    const state = deal(["a", "b", "c"], [opener, num(8), next]);

    choose(state, "a", "b", random);

    expect(snapshot(state)).toMatchObject({
      deck: [next.id],
      players: { a: { hand: [], status: "active" } },
      turnId: "a",
    });
    expect(canStay(state, "a")).toBeFalsy();
    expect(() => {
      stay(state, "a", random);
    }).toThrow(GameError);

    hit(state, "a", random);

    expect(ids(seat(state, "a").hand)).toStrictEqual([next.id]);
  });
});

describe("3. revealed cards", () => {
  it("A holds 9 and Second Chance and hits a 9: both go to discard, no replacement, play advances", () => {
    const nine = num(9);
    const state = deal(["a", "b", "c"], [nine, num(4), num(5)]);
    const chance = secondChance();
    seat(state, "a").hand.push(chance);
    const duplicate = num(9);
    const next = num(11);
    rig(state, [duplicate, next]);

    hit(state, "a", random);

    expect(snapshot(state)).toMatchObject({
      deck: [next.id],
      discard: [chance.id, duplicate.id],
      players: { a: { hand: [nine.id], status: "active" } },
      turnId: "b",
    });
  });
});

describe("4. Flip Three", () => {
  it("A owns Second Chance and reveals another first: the gift resolves before draw two", () => {
    const [nine, cCard] = [num(9), num(5)];
    const state = deal(["a", "b", "c"], [nine, num(4), cCard]);
    const original = secondChance();
    seat(state, "a").hand.push(original);
    const extra = secondChance();
    const [two, three] = [num(2), num(3)];
    const next = num(11);
    rig(state, [flipThree(), extra, two, three, next]);

    hit(state, "a", random);
    choose(state, "a", "a", random);

    expect(snapshot(state)).toMatchObject({
      choice: { cardId: extra.id, chooserId: "a", options: ["b", "c"] },
      deck: [next.id, three.id, two.id],
    });

    const beforeGift = state.dealSeq;

    expect(state.dealHistory.at(-1)).toMatchObject({
      card: extra,
      flip: { index: 1, total: 3 },
      playerId: "a",
      result: { kind: "choice" },
      type: "draw",
    });

    choose(state, "a", "c", random);

    expect(
      state.dealHistory.filter(({ seq }) => seq > beforeGift)
    ).toMatchObject([
      {
        card: extra,
        result: { byId: "a", kind: "gift", playerId: "c" },
        source: "choice",
        type: "action",
      },
      { card: two, flip: { index: 2, total: 3 }, type: "draw" },
      { card: three, flip: { index: 3, total: 3 }, type: "draw" },
    ]);

    expect(snapshot(state)).toMatchObject({
      deck: [next.id],
      players: {
        a: { hand: [nine.id, original.id, two.id, three.id] },
        c: { hand: [cCard.id, extra.id] },
      },
    });
  });

  it("discards the extra Second Chance when nobody qualifies and keeps drawing", () => {
    const nine = num(9);
    const state = deal(["a", "b", "c"], [nine, num(4), num(5)]);
    const original = secondChance();
    seat(state, "a").hand.push(original);
    seat(state, "b").hand.push(secondChance());
    seat(state, "c").hand.push(secondChance());
    const trigger = flipThree();
    const extra = secondChance();
    const [two, three] = [num(2), num(3)];
    rig(state, [trigger, extra, two, three]);

    hit(state, "a", random);
    choose(state, "a", "a", random);

    expect(snapshot(state)).toMatchObject({
      choice: null,
      discard: [extra.id, trigger.id],
      players: { a: { hand: [nine.id, original.id, two.id, three.id] } },
      turnId: "b",
    });
  });

  it("A holds 9; forced [Freeze, 9, …]: busts on draw two, Freeze discarded unassigned, draw three stays", () => {
    const state = deal(["a", "b", "c"], [num(9), num(4), num(5)]);
    const trigger = flipThree();
    const held = freeze();
    const duplicate = num(9);
    const unflipped = num(6);
    rig(state, [trigger, held, duplicate, unflipped]);

    hit(state, "a", random);
    choose(state, "a", "a", random);

    expect(seat(state, "a").bustCard).toBe(duplicate);
    expect(snapshot(state)).toMatchObject({
      choice: null,
      deck: [unflipped.id],
      discard: [trigger.id, held.id],
      players: { a: { status: "busted" } },
      turnId: "b",
    });
  });

  it("A holds five Numbers; forced [+4, Second Chance, sixth]: three draws, six Numbers, no bonus", () => {
    const state = deal(["a", "b", "c"], [num(1), num(10), num(11)]);
    seat(state, "a").hand.push(num(2), num(3), num(4), num(5));
    const next = num(12);
    rig(state, [flipThree(), plus(4), secondChance(), num(6), next]);

    hit(state, "a", random);
    choose(state, "a", "a", random);

    const a = seat(state, "a");

    expect(countUniqueNumberCards(a.hand)).toBe(6);
    expect(calculateRoundScore(a.hand)).toMatchObject({
      flipSeven: false,
      total: 21 + 4,
    });
    expect(snapshot(state)).toMatchObject({
      deck: [next.id],
      phase: "playing",
      players: { a: { status: "active" } },
      turnId: "b",
    });
  });
});

describe("5. scoring", () => {
  it("A completes a Flip 7 with 0–6, ×2 and +8 for 65; others bank theirs; busted earn zero", () => {
    const state = deal(["a", "b", "c", "d"], [num(0), num(10), num(5), num(7)]);

    seat(state, "a").hand.push(num(1), num(2), num(3), num(4), num(5), plus(8));
    rig(state, [double(), num(5), num(3), num(6)]);

    hit(state, "a", random);
    stay(state, "b", random);
    hit(state, "c", random);
    hit(state, "d", random);
    hit(state, "a", random);

    expect(seat(state, "d").lastRound?.flipSeven).toBeFalsy();
    expect(snapshot(state)).toMatchObject({
      phase: "roundOver",
      turnId: null,
    });
    expect(scores(state)).toStrictEqual({ a: 65, b: 10, c: 0, d: 10 });
  });
});

describe("5. card lifecycle", () => {
  it("reshuffles only the discard pile mid–Flip Three, keeping holders, held cards and the draw count", () => {
    const state = deal(["a", "b", "c"], [num(9), num(4), num(5)]);
    stay(state, "a", random);
    const aHand = ids(seat(state, "a").hand);
    const trigger = flipThree();
    const held = freeze();
    const old = [num(11), num(12), plus(6)];
    rig(state, [trigger, held]);
    state.discard = [...old];

    hit(state, "b", random);
    choose(state, "b", "c", random);

    const cNew = seat(state, "c").hand.slice(1);

    expect(cNew).toHaveLength(2);
    expect(sortedIds([...cNew, ...state.deck])).toStrictEqual(sortedIds(old));
    expect(snapshot(state)).toMatchObject({
      choice: { cardId: held.id, chooserId: "c", options: ["b", "c"] },
      discard: [trigger.id],
      players: { a: { hand: aHand } },
    });
    expect(state.log).toContainEqual(
      expect.objectContaining({
        event: { type: "deckReshuffled" },
      })
    );
  });
});

describe("5. no cards left to draw", () => {
  it("ends the round on a Hit with both piles empty and scores everyone who hasn't busted", () => {
    const state = deal(["a", "b", "c"], [num(9), num(4), num(5)]);
    seat(state, "b").hand.push(plus(4));
    rig(state, []);
    state.discard = [];

    hit(state, "a", random);

    expect(snapshot(state)).toMatchObject({
      phase: "roundOver",
      turnId: null,
    });
    expect(scores(state)).toStrictEqual({ a: 9, b: 8, c: 5 });
    expect(state.log).toContainEqual(
      expect.objectContaining({
        event: { type: "outOfCards" },
      })
    );
  });

  it("ends the round mid–Flip Three and discards its held cards", () => {
    const state = deal(["a", "b", "c"], [num(9), num(4), num(5)]);
    const trigger = flipThree();
    const held = freeze();
    rig(state, [trigger, num(1), held]);
    state.discard = [];

    hit(state, "a", random);
    choose(state, "a", "b", random);

    expect(sortedIds(state.discard)).toStrictEqual(sortedIds([trigger, held]));
    expect(snapshot(state)).toMatchObject({
      choice: null,
      phase: "roundOver",
      players: { b: { score: 5 } },
    });
  });

  it("ends the round during the opening deal and recycles the table next round", () => {
    const state = betweenRounds(["a", "b", "c"]);
    const opener = num(9);
    rig(state, [opener]);

    nextRound(state, "a", random);

    expect(snapshot(state)).toMatchObject({
      phase: "roundOver",
      players: { a: { score: 9 }, b: { hand: [] } },
    });

    nextRound(state, "a", random);

    expect(snapshot(state)).toMatchObject({
      phase: "roundOver",
      players: { b: { hand: [opener.id] } },
    });
  });
});
