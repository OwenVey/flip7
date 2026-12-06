import { describe, expect, it } from "vite-plus/test";

import {
  dealRound as setup,
  flipThree,
  freeze,
  num,
  playerOf as player,
  plus as additiveModifier,
  random,
  rig,
  secondChance,
} from "../test/deal-game";
import {
  addPlayer,
  backToLobby,
  chat,
  choose,
  configure,
  createGame,
  GameError,
  hit,
  makeHost,
  nextRound,
  playFor,
  playForAbsent,
  playMove,
  reactToChat,
  startGame,
  stay,
  evict,
} from "./engine";
import type { GameState } from "./engine";
import { isChat, LOG_LIMIT } from "./game-log";
import { STALE_MOVE, waitingOn } from "./moves";
import { parseServerMessage, toRoomView, toStateMessage } from "./protocol";

const lastEvent = (state: GameState, fromEnd = 1) => {
  const entry = state.log.at(-fromEnd);

  return entry === undefined || isChat(entry) ? undefined : entry.event;
};

describe("a round", () => {
  it("rejects moves out of turn", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    expect(() => {
      hit(state, "b", random);
    }).toThrow(GameError);
  });

  it("records each flip of a Flip Three and what became of it", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    rig(state, [flipThree(), num(1), freeze(), num(3)]);
    hit(state, "a", random);
    choose(state, "a", "b", random);

    expect(
      state.dealHistory
        .filter((event) => event.type === "draw")
        .slice(-4)
        .map(({ flip, result, playerId }) => ({
          flip: flip?.index ?? null,
          outcome: result.kind,
          playerId,
        }))
    ).toStrictEqual([
      { flip: null, outcome: "choice", playerId: "a" },
      { flip: 1, outcome: "kept", playerId: "b" },
      { flip: 2, outcome: "held", playerId: "b" },
      { flip: 3, outcome: "bust", playerId: "b" },
    ]);
  });

  it("serializes round-end score breakdowns over the wire on a Flip 7", () => {
    const state = setup(["a", "b"], [num(1), num(12)]);
    player(state, "b").hand.push(additiveModifier(4));
    player(state, "a").hand.push(num(2), num(3), num(4), num(5), num(6));
    rig(state, [num(7)]);
    hit(state, "a", random);
    expect(state.phase).toBe("roundOver");

    const raw = JSON.stringify(toStateMessage("ABCDE", state, {}, 0));
    expect(raw).toContain('"kind":"modifier"');
    expect(parseServerMessage(raw)).toMatchObject({
      room: {
        players: [
          { lastRound: { flipSeven: true }, status: "flipSeven" },
          { lastRound: { modifiers: 4 } },
        ],
      },
      type: "state",
    });
  });
});

describe("the Move sequence", () => {
  it("moves on when the last active player hits and is waited on again", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    stay(state, "a", random);
    const before = state.moveSeq;

    rig(state, [num(7)]);
    playMove(state, "b", { moveSeq: before, type: "hit" }, random);

    expect(state.turnId).toBe("b");
    expect(state.moveSeq).not.toBe(before);
    expect(() => {
      playMove(state, "b", { moveSeq: before, type: "hit" }, random);
    }).toThrow(STALE_MOVE);
    expect(player(state, "b").hand).toHaveLength(2);
  });

  it("moves on when a choice opens and again when it is made", () => {
    const state = setup(["a", "b", "c"], [num(5), num(3), num(8)]);
    rig(state, [freeze()]);
    const atTurn = state.moveSeq;

    hit(state, "a", random);
    const atChoice = state.moveSeq;
    expect(state.choice?.chooserId).toBe("a");
    expect(atChoice).not.toBe(atTurn);

    choose(state, "a", "c", random);
    expect(state.moveSeq).not.toBe(atChoice);
  });

  it("stays put for chat, reactions, settings and presence", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    const before = state.moveSeq;

    chat(state, "b", "hi");
    reactToChat(state, "a", state.logSeq, "👍");
    configure(state, "a", { botSpeed: "fast", locked: true });
    player(state, "b").connected = false;

    expect(state.moveSeq).toBe(before);
  });

  it("moves on when the player it waits on leaves, but not for anyone else", () => {
    const state = setup(["a", "b", "c"], [num(5), num(3), num(8)]);
    const before = state.moveSeq;

    evict(state, "c", { how: "left" }, random);
    expect(state.moveSeq).toBe(before);

    evict(state, "a", { how: "left" }, random);
    expect(state.moveSeq).not.toBe(before);
  });

  it("moves on for a new round and a return to the lobby", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    stay(state, "a", random);
    stay(state, "b", random);
    const atResults = state.moveSeq;

    expect(() => {
      nextRound(state, "a", random, atResults - 1);
    }).toThrow(STALE_MOVE);

    nextRound(state, "a", random, atResults);
    expect(state.moveSeq).not.toBe(atResults);

    state.phase = "gameOver";
    const atGameOver = state.moveSeq;
    backToLobby(state, "a", atGameOver);
    expect(state.moveSeq).not.toBe(atGameOver);
  });
});

describe("winning and leaving", () => {
  it("ends the game at the winning score the host picked", () => {
    const state = setup(["a", "b"], [num(10), num(3)]);
    state.settings = { botSpeed: "normal", locked: false, targetScore: 100 };
    player(state, "a").score = 95;
    stay(state, "a", random);
    stay(state, "b", random);
    expect(state.phase).toBe("gameOver");
    expect(state.winnerIds).toStrictEqual(["a"]);
  });

  it("retains a departed winner in the room view after chat rolls the log over", () => {
    const state = setup(["a", "b"], [num(10), num(3)]);
    player(state, "a").score = 195;
    stay(state, "a", random);
    stay(state, "b", random);
    evict(state, "a", { how: "left" }, random);

    for (let count = 0; count < LOG_LIMIT; count += 1) {
      chat(state, "b", `message ${count}`);
    }

    const view = toRoomView("ABCDE", state);
    expect(view.log.every(isChat)).toBeTruthy();
    expect(view.players.map((entry) => entry.id)).toStrictEqual(["b"]);
    expect(view.winner).toMatchObject({ id: "a", name: "a", points: 205 });
  });

  it("passes the turn and the host on when a player is removed", () => {
    const state = setup(["a", "b", "c"], [num(1), num(2), num(3)]);

    evict(state, "a", { how: "left" }, random);
    expect(state.hostId).toBe("b");
    expect(state.turnId).toBe("b");
  });

  it("rejects a name someone in the room already has", () => {
    const state = createGame();
    addPlayer(state, "a", "Ana", 1);
    expect(() => {
      addPlayer(state, "b", "ana", 1);
    }).toThrow(GameError);
  });

  it("rejects a name that only looks different through compatibility forms", () => {
    const state = createGame();
    addPlayer(state, "a", "Ana", 1);
    expect(() => {
      addPlayer(state, "b", "\uFF21\uFF4E\uFF41", 1);
    }).toThrow(GameError);
    expect(() => {
      addPlayer(state, "c", "\u{1D400}\u{1D427}\u{1D41A}", 1);
    }).toThrow(GameError);
  });

  it("returns to the lobby when too few players remain", () => {
    const state = setup(["a", "b"], [num(1), num(2)]);
    evict(state, "b", { how: "left" }, random);
    expect(state.phase).toBe("lobby");
    expect(state.players).toHaveLength(1);
  });

  it("drops a pending choice that belongs to a removed player", () => {
    const state = setup(["a", "b", "c"], [num(5), num(3), num(8)]);

    rig(state, [freeze()]);
    hit(state, "a", random);
    evict(state, "a", { how: "left" }, random);
    expect(state.choice).toBeNull();
    expect(state.turnId).toBe("b");
  });
});

describe("evicting a player", () => {
  it("keeps abandonment in its round and puts subsequent lobby entries before the game", () => {
    const state = setup(["a", "b"], [num(1), num(2)]);

    evict(state, "b", { how: "left" }, random);
    chat(state, "a", "Anyone for another game?");
    addPlayer(state, "c", "c", 1);

    expect(state.round).toBe(0);
    expect(state.log.slice(-4)).toMatchObject([
      { event: { how: "left", type: "evicted" }, round: 1 },
      { event: { type: "gameAbandoned" }, round: 1 },
      { round: 0, text: "Anyone for another game?" },
      { event: { type: "joined" }, round: 0 },
    ]);
  });

  it("logs a kick before resuming the opening deal and resolving its next action card", () => {
    const chance = secondChance();
    const state = setup(["a", "b", "c"], [num(1), freeze(), chance]);
    expect(state.choice?.chooserId).toBe("b");

    evict(state, "b", { by: "a", how: "kicked" }, random);

    expect(lastEvent(state, 2)).toMatchObject({
      how: "kicked",
      type: "evicted",
    });
    expect(lastEvent(state)).toMatchObject({
      player: { id: "c" },
      type: "secondChanceKept",
    });
    expect(player(state, "c").hand).toContainEqual(chance);
  });

  it("logs switching to Spectator before settling the round", () => {
    const state = setup(["a", "b", "c"], [num(1), num(2), num(3)]);
    stay(state, "a", random);
    stay(state, "b", random);

    evict(state, "c", { how: "leftToWatch" }, random);

    expect(state.log.slice(-2)).toMatchObject([
      { event: { how: "leftToWatch", type: "evicted" }, round: 1 },
      {
        event: { scores: [{ points: 1 }, { points: 2 }], type: "roundOver" },
        round: 1,
      },
    ]);
  });

  it("holds frozen and busted players' table cards until round cleanup", () => {
    const frozenNumber = num(3);
    const bustedNumber = num(8);

    const state = setup(
      ["a", "b", "c", "d"],
      [num(5), frozenNumber, bustedNumber, num(4)]
    );

    const freezeCard = freeze();
    const duplicate = num(8);
    const eligibleDiscard = num(6);
    rig(state, [freezeCard, duplicate]);
    state.discard = [eligibleDiscard];

    hit(state, "a", random);
    choose(state, "a", "b", random);
    hit(state, "c", random);
    evict(state, "b", { how: "left" }, random);
    evict(state, "c", { by: "a", how: "kicked" }, random);

    expect(state.discard).toStrictEqual([eligibleDiscard]);
    hit(state, "d", random);

    expect(player(state, "d").hand).toContainEqual(eligibleDiscard);
    expect({ deck: state.deck, discard: state.discard }).toStrictEqual({
      deck: [],
      discard: [],
    });
    stay(state, "a", random);
    stay(state, "d", random);

    rig(state, [num(1), num(2)]);
    nextRound(state, "a", random);

    expect(state.discard).toStrictEqual(
      expect.arrayContaining([
        frozenNumber,
        freezeCard,
        bustedNumber,
        duplicate,
      ])
    );
    expect(state.evictedCards).toStrictEqual([]);
  });

  it("lets the host kick another player and says so", () => {
    const state = setup(["a", "b", "c"], [num(1), num(2), num(3)]);

    evict(state, "b", { by: "a", how: "kicked" }, random);

    expect(state.players.map((candidate) => candidate.id)).toStrictEqual([
      "a",
      "c",
    ]);
    expect(state.log.at(-1)).toMatchObject({
      event: { how: "kicked", player: { id: "b", name: "b" }, type: "evicted" },
    });
  });

  it("only lets the host kick, and not themselves", () => {
    const state = setup(["a", "b"], [num(1), num(2)]);

    expect(() => {
      evict(state, "a", { by: "b", how: "kicked" }, random);
    }).toThrow("Only the host can remove players.");
    expect(() => {
      evict(state, "a", { by: "a", how: "kicked" }, random);
    }).toThrow("Use Leave to leave the room.");
    expect(state.players).toHaveLength(2);
  });

  it("rejects kicking someone who already left", () => {
    const state = setup(["a", "b"], [num(1), num(2)]);

    expect(() => {
      evict(state, "z", { by: "a", how: "kicked" }, random);
    }).toThrow("That player already left.");
  });

  it("lets a player leave and says so", () => {
    const state = setup(["a", "b", "c"], [num(1), num(2), num(3)]);

    evict(state, "a", { how: "left" }, random);

    expect(state.hostId).toBe("b");
    expect(state.log.at(-1)).toMatchObject({
      event: { how: "left", player: { id: "a", name: "a" }, type: "evicted" },
    });
  });
});

describe("handing over hosting", () => {
  it("lets the host hand hosting to another online player and says so", () => {
    const state = setup(["a", "b", "c"], [num(1), num(2), num(3)]);

    makeHost(state, "a", "c");

    expect(state.hostId).toBe("c");
    expect(state.log.at(-1)).toMatchObject({
      event: {
        by: { id: "a", name: "a" },
        how: "given",
        player: { id: "c", name: "c" },
        type: "hostChanged",
      },
    });
    expect(() => {
      makeHost(state, "a", "b");
    }).toThrow("Only the host can hand over hosting.");
  });
});

describe("an offline player", () => {
  it("hits when they have no cards yet", () => {
    const state = setup(["a", "b", "c"], [freeze(), num(3), num(4)]);

    choose(state, "a", "b", random);
    rig(state, [num(9)]);
    player(state, "a").connected = false;
    expect(playForAbsent(state, random)).toBeTruthy();
    expect(player(state, "a").hand).toHaveLength(1);
    expect(player(state, "a").status).toBe("active");
  });

  it("stays when the game is waiting on their turn", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    expect(waitingOn(state)?.playerId ?? null).toBe("a");
    expect(playForAbsent(state, random)).toBeFalsy();

    player(state, "a").connected = false;
    expect(playForAbsent(state, random)).toBeTruthy();
    expect(state.turnId).toBe("b");
    expect(lastEvent(state)).toStrictEqual({
      by: { kind: "game" },
      player: { id: "a", name: "a" },
      points: 5,
      type: "stayed",
    });
  });

  it("gives their action card to someone else", () => {
    const state = setup(["a", "b", "c"], [num(5), num(3), num(8)]);

    rig(state, [freeze()]);
    hit(state, "a", random);
    expect(waitingOn(state)?.playerId ?? null).toBe("a");

    player(state, "a").connected = false;
    expect(playForAbsent(state, random)).toBeTruthy();
    expect(state.choice).toBeNull();
    expect(player(state, "a").status).toBe("active");
    expect(
      state.players.filter((candidate) => candidate.status === "frozen")
    ).toHaveLength(1);
  });

  it("isn't waited on outside a round", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    stay(state, "a", random);
    stay(state, "b", random);
    expect(state.phase).toBe("roundOver");
    expect(waitingOn(state)?.playerId ?? null).toBeNull();
  });
});

describe("the host moving for an offline player", () => {
  it("stays for them", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    stay(state, "a", random);
    player(state, "b").connected = false;

    playFor(state, "a", "b", { moveSeq: state.moveSeq, type: "stay" }, random);

    expect(player(state, "b").status).toBe("stayed");
    expect(lastEvent(state, 2)).toStrictEqual({
      by: { host: { id: "a", name: "a" }, kind: "host" },
      player: { id: "b", name: "b" },
      points: 3,
      type: "stayed",
    });
  });

  it("hits for them", () => {
    const state = setup(["a", "b", "c"], [num(5), num(3), num(8)]);
    stay(state, "a", random);
    player(state, "b").connected = false;
    rig(state, [num(7)]);

    playFor(state, "a", "b", { moveSeq: state.moveSeq, type: "hit" }, random);

    expect(player(state, "b").hand).toHaveLength(2);
    expect(state.turnId).toBe("c");
    expect(lastEvent(state)).toStrictEqual({
      by: { host: { id: "a", name: "a" }, kind: "host" },
      move: "hit",
      player: { id: "b", name: "b" },
      type: "movedForOffline",
    });
  });

  it("chooses who gets their action card", () => {
    const state = setup(["a", "b", "c"], [num(5), num(3), num(8)]);
    stay(state, "a", random);
    rig(state, [freeze()]);
    hit(state, "b", random);
    player(state, "b").connected = false;

    playFor(
      state,
      "a",
      "b",
      { moveSeq: state.moveSeq, targetId: "c", type: "choose" },
      random
    );

    expect(state.choice).toBeNull();
    expect(player(state, "c").status).toBe("frozen");
  });

  it("is only for the host, and only while the game waits on that offline player", () => {
    const state = setup(["a", "b", "c"], [num(5), num(3), num(8)]);
    stay(state, "a", random);

    expect(() => {
      playFor(
        state,
        "a",
        "b",
        { moveSeq: state.moveSeq, type: "stay" },
        random
      );
    }).toThrow("b is back online, so it's their move.");

    player(state, "b").connected = false;
    expect(() => {
      playFor(
        state,
        "c",
        "b",
        { moveSeq: state.moveSeq, type: "stay" },
        random
      );
    }).toThrow("Only the host can do that.");

    player(state, "c").connected = false;
    expect(() => {
      playFor(state, "a", "c", { moveSeq: state.moveSeq, type: "hit" }, random);
    }).toThrow("The game isn't waiting on c.");
    expect(state.turnId).toBe("b");
  });
});

describe("the game log", () => {
  it("records a Stay with what the hand scored", () => {
    const state = setup(["a", "b"], [num(10), num(3)]);
    stay(state, "a", random);

    expect(lastEvent(state)).toStrictEqual({
      by: { kind: "player" },
      player: { id: "a", name: "a" },
      points: 10,
      type: "stayed",
    });
  });

  it("says how many points a Freeze banks, even none", () => {
    const state = setup(["a", "b", "c"], [freeze(), num(3), num(4)]);

    choose(state, "a", "b", random);

    expect(state.log).toContainEqual(
      expect.objectContaining({
        event: {
          by: { id: "a", name: "a" },
          points: 0,
          target: { id: "b", name: "b" },
          type: "frozen",
        },
      })
    );
  });

  it("numbers each game and files lobby entries under round 0", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    expect(state.log.at(-1)?.game).toBe(1);

    state.phase = "gameOver";
    backToLobby(state, "a");
    addPlayer(state, "c", "c", 1);
    expect(state.log.at(-1)).toMatchObject({ game: 1, round: 0 });

    startGame(state, "a", random);
    expect(state.log.at(-1)).toMatchObject({ game: 2, round: 1 });
  });

  it("starts over for each game, lobby chat included, without reusing ids", () => {
    const state = createGame();
    addPlayer(state, "a", "a", 1);
    addPlayer(state, "b", "b", 2);
    chat(state, "a", "ready?");
    const lobbySeq = state.logSeq;

    startGame(state, "a", random);

    expect(state.logClearedAt).toBe(lobbySeq);
    expect(state.log.length).toBeGreaterThan(0);
    expect(state.log.every((entry) => entry.game === 1)).toBeTruthy();
    expect(state.log[0]?.id).toBe(lobbySeq + 1);
    expect(state.log.some((entry) => isChat(entry))).toBeFalsy();
  });

  it("keeps the log when a start is refused", () => {
    const state = createGame();
    addPlayer(state, "a", "a", 1);
    chat(state, "a", "anyone?");

    expect(() => {
      startGame(state, "a", random);
    }).toThrow(GameError);
    expect(state.log.at(-1)).toMatchObject({ text: "anyone?" });
    expect(state.logClearedAt).toBe(0);
  });
});

describe("playing again", () => {
  it("starts a fresh game straight from game over", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    stay(state, "a", random);
    stay(state, "b", random);
    state.phase = "gameOver";
    state.winnerIds = ["a"];
    state.winner = { id: "a", name: "a", points: 250 };

    player(state, "a").score = 250;
    player(state, "b").score = 210;

    startGame(state, "a", random);

    expect(state.phase).toBe("playing");
    expect(state.round).toBe(1);
    expect(state).toMatchObject({ winner: null, winnerIds: [] });
    expect(state.players.map(({ score }) => score)).toStrictEqual([0, 0]);
    expect(state.log.at(-1)?.game).toBe(2);
  });

  it("starts the log over, carrying on its ids", () => {
    const state = setup(["a", "b"], [num(5), num(3)]);
    state.phase = "gameOver";
    chat(state, "b", "again!");
    const lastSeq = state.logSeq;
    reactToChat(state, "a", lastSeq, "👍");

    startGame(state, "a", random);

    expect(state.logClearedAt).toBe(lastSeq);
    expect(state.log.every((entry) => entry.game === 2)).toBeTruthy();
    expect(state.log[0]?.id).toBe(lastSeq + 1);
    expect(state.chatReactions.size).toBe(0);
  });
});

describe(chat, () => {
  it("adds a player's message to the log with their name and avatar", () => {
    const state = createGame();
    addPlayer(state, "a", "Ana", 9);

    chat(state, "a", "  good   luck\n everyone ");

    expect(state.log.at(-1)).toMatchObject({
      from: { avatar: 9, id: "a", name: "Ana" },
      round: 0,
      text: "good luck everyone",
    });
  });

  it("only accepts messages from players in the room", () => {
    const state = createGame();

    expect(() => {
      chat(state, "ghost", "hi");
    }).toThrow(GameError);
  });
});

const pendingAssignment = () => {
  const state = setup(["a", "b", "c", "d"], [num(5), num(3), num(8), num(4)]);
  const heldFreeze = freeze();
  const heldFlipThree = flipThree();
  rig(state, [flipThree(), num(1), heldFreeze, heldFlipThree]);

  hit(state, "a", random);
  choose(state, "a", "b", random);
  choose(state, "b", "c", random);

  return { heldFlipThree, heldFreeze, state };
};

describe("held action cards through eviction", () => {
  it("discards both assigned and unassigned cards when the chooser leaves", () => {
    const { heldFlipThree, heldFreeze, state } = pendingAssignment();
    const before = toRoomView("ABCDE", state);
    const mark = state.discard.length;
    const beforeEviction = state.dealSeq;

    evict(state, "b", { how: "left" }, random);

    expect(before).toMatchObject({
      choice: { card: heldFlipThree, chooserId: "b" },
      held: [{ card: heldFreeze, ownerId: "c" }],
    });
    expect(toRoomView("ABCDE", state)).toMatchObject({
      choice: null,
      held: [],
      phase: "playing",
    });
    expect({
      discarded: state.discard.slice(mark),
      targetStatus: player(state, "c").status,
    }).toStrictEqual({
      discarded: [heldFlipThree, heldFreeze],
      targetStatus: "active",
    });
    expect(
      state.dealHistory.filter(({ seq }) => seq > beforeEviction)
    ).toMatchObject([
      {
        card: heldFlipThree,
        result: { kind: "discard", playerId: "b" },
        source: "held",
        type: "action",
      },
      {
        card: heldFreeze,
        result: { kind: "discard", playerId: "c" },
        source: "held",
        type: "action",
      },
    ]);
  });

  it("retains a target's held card until the assignment reaches its discard slot", () => {
    const { heldFlipThree, heldFreeze, state } = pendingAssignment();
    const spareDraws = [num(2), num(6), num(7)];
    rig(state, spareDraws);

    const beforeEviction = state.dealSeq;
    evict(state, "c", { how: "left" }, random);

    expect(toRoomView("ABCDE", state)).toMatchObject({
      choice: { card: heldFlipThree, chooserId: "b", options: ["a", "b", "d"] },
      dealSeq: beforeEviction,
      held: [{ card: heldFreeze, ownerId: "c" }],
    });
    expect(state.discard).not.toContainEqual(heldFreeze);

    choose(state, "b", "a", random);

    expect(
      state.dealHistory.filter(({ seq }) => seq > beforeEviction).slice(0, 2)
    ).toMatchObject([
      {
        card: heldFlipThree,
        result: { kind: "assigned", playerId: "a" },
        source: "held",
        type: "action",
      },
      {
        card: heldFreeze,
        result: { kind: "discard", playerId: "c" },
        source: "held",
        type: "action",
      },
    ]);
    expect({
      freezeDiscarded: state.discard.includes(heldFreeze),
      room: toRoomView("ABCDE", state),
    }).toMatchObject({
      freezeDiscarded: true,
      room: { choice: null, held: [] },
    });
    expect(state.log).toContainEqual(
      expect.objectContaining({
        event: { card: "freeze", target: null, type: "actionDiscarded" },
      })
    );
  });

  it("discards a queued card at its execution slot after its target is kicked", () => {
    const state = setup(["a", "b", "c", "d"], [num(5), num(3), num(8), num(4)]);
    const queuedFreeze = freeze();
    const nextChoice = freeze();
    rig(state, [
      flipThree(),
      num(1),
      flipThree(),
      queuedFreeze,
      num(2),
      num(6),
      nextChoice,
    ]);
    hit(state, "a", random);
    choose(state, "a", "b", random);
    choose(state, "b", "d", random);
    choose(state, "b", "c", random);

    expect(toRoomView("ABCDE", state)).toMatchObject({
      choice: { card: nextChoice, chooserId: "d" },
      held: [{ card: queuedFreeze, ownerId: "c" }],
    });

    const beforeEviction = state.dealSeq;
    evict(state, "c", { by: "a", how: "kicked" }, random);

    expect(state.discard).not.toContainEqual(queuedFreeze);
    expect(toRoomView("ABCDE", state)).toMatchObject({
      choice: { card: nextChoice, chooserId: "d", options: ["a", "b", "d"] },
      dealSeq: beforeEviction,
      held: [{ card: queuedFreeze, ownerId: "c" }],
    });

    choose(state, "d", "a", random);

    expect(
      state.dealHistory.filter(({ seq }) => seq > beforeEviction)
    ).toMatchObject([
      {
        card: nextChoice,
        result: { kind: "assigned", playerId: "a" },
        source: "held",
        type: "action",
      },
      {
        card: queuedFreeze,
        result: { kind: "discard", playerId: "c" },
        source: "held",
        type: "action",
      },
      {
        card: nextChoice,
        result: { byId: "d", kind: "freeze", playerId: "a" },
        source: "held",
        type: "action",
      },
    ]);
    expect({
      freezeDiscarded: state.discard.includes(queuedFreeze),
      room: toRoomView("ABCDE", state),
    }).toMatchObject({
      freezeDiscarded: true,
      room: { choice: null, held: [] },
    });
  });
});
