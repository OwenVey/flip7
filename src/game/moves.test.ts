import { describe, expect, it } from "vitest";

import {
  dealRound as round,
  freeze,
  num,
  random,
  rig,
} from "../test/deal-game";
import { addBot, addPlayer, createGame, hit, stay } from "./engine";
import type { GameState } from "./engine";
import {
  availableMoves,
  canHost,
  nextHost,
  rejectMove,
  STALE_MOVE,
  waitingOn,
} from "./moves";
import type { AvailableMoves, Move, MovesView, PlayMove } from "./moves";

const lobby = (names: string[]) => {
  const state = createGame();

  for (const name of names) {
    addPlayer(state, name, name, 1);
  }

  return state;
};

const makeBot = (state: GameState, id: string) => {
  const player = state.players.find((candidate) => candidate.id === id);

  if (player) {
    player.bot = true;
  }
};

const goOffline = (state: GameState, id: string) => {
  const player = state.players.find((candidate) => candidate.id === id);

  if (player) {
    player.connected = false;
  }
};

describe(waitingOn, () => {
  it("is nobody outside a round", () => {
    expect(waitingOn(lobby(["a", "b"]))).toBeNull();
  });

  it("is the player whose turn it is, with whether they can stay", () => {
    const state = round(["a", "b"], [num(5), num(3)]);

    expect(waitingOn(state)).toStrictEqual({
      canStay: true,
      offline: false,
      playerId: "a",
    });
  });

  it("is the chooser while an action card waits on a choice", () => {
    const state = round(["a", "b", "c"], [num(5), num(3), num(8)]);
    rig(state, [freeze()]);
    hit(state, "a", random);
    goOffline(state, "a");

    expect(waitingOn(state)).toMatchObject({ offline: true, playerId: "a" });
  });
});

describe(availableMoves, () => {
  it("offers hit and stay on your turn, and nothing to the others", () => {
    const state = round(["a", "b"], [num(5), num(3)]);

    expect(availableMoves(state, "a")).toMatchObject({
      choice: null,
      turn: { canStay: true, forId: undefined },
    });
    expect(availableMoves(state, "b")).toMatchObject({
      choice: null,
      turn: null,
    });
  });

  it("offers the host the move an offline player owes", () => {
    const state = round(["a", "b"], [num(5), num(3)]);
    stay(state, "a", random);
    goOffline(state, "b");

    expect(availableMoves(state, "a").turn).toStrictEqual({
      canStay: true,
      forId: "b",
    });
  });

  it("offers a choice to the chooser, or to the host when the chooser is offline", () => {
    const state = round(["a", "b", "c"], [num(5), num(3), num(8)]);
    stay(state, "a", random);
    rig(state, [freeze()]);
    hit(state, "b", random);

    expect(availableMoves(state, "b").choice).toStrictEqual({
      forId: undefined,
      targets: ["b", "c"],
    });
    expect(availableMoves(state, "a").choice).toBeNull();

    goOffline(state, "b");
    expect(availableMoves(state, "a").choice).toStrictEqual({
      forId: "b",
      targets: ["b", "c"],
    });
    expect(availableMoves(state, "c").choice).toBeNull();
  });

  it("lets the host start once enough players have joined, and kick anyone else", () => {
    expect(availableMoves(lobby(["a"]), "a").host.start).toBeFalsy();
    expect(availableMoves(lobby(["a", "b"]), "a").host).toStrictEqual({
      addBot: true,
      configure: true,
      kick: ["b"],
      lobby: false,
      makeHost: ["b"],
      nextRound: false,
      setTargetScore: true,
      start: true,
    });
    expect(availableMoves(lobby(["a", "b"]), "b").host).toStrictEqual({
      addBot: false,
      configure: false,
      kick: [],
      lobby: false,
      makeHost: [],
      nextRound: false,
      setTargetScore: false,
      start: false,
    });
  });
});

describe(rejectMove, () => {
  it("explains why a move isn't allowed", () => {
    const state = round(["a", "b"], [num(5), num(3)]);

    expect(rejectMove(state, "b", { type: "hit" })).toBe("It isn't your turn.");
    expect(rejectMove(state, "b", { forId: "a", type: "hit" })).toBe(
      "Only the host can do that."
    );
    expect(rejectMove(state, "a", { forId: "b", type: "stay" })).toBe(
      "b is back online, so it's their move."
    );
    expect(rejectMove(state, "a", { type: "nextRound" })).toBe(
      "The round isn't over yet."
    );
    expect(rejectMove(state, "a", { playerId: "a", type: "kick" })).toBe(
      "Use Leave to leave the room."
    );
  });

  it("refuses a command made for a Move the table has moved past", () => {
    const state = round(["a", "b"], [num(5), num(3)]);
    const { moveSeq } = state;

    expect(rejectMove(state, "a", { moveSeq, type: "hit" })).toBeNull();
    expect(rejectMove(state, "a", { moveSeq: moveSeq - 1, type: "hit" })).toBe(
      STALE_MOVE
    );
    expect(
      rejectMove(state, "a", { moveSeq: moveSeq - 1, type: "nextRound" })
    ).toBe(STALE_MOVE);
  });

  it("explains an empty hand to the player and to the host moving for them", () => {
    const state = round(["a", "b"], [num(5), num(3)]);
    stay(state, "a", random);
    const player = state.players.find(({ id }) => id === "b");
    player?.hand.splice(0);
    goOffline(state, "b");

    expect(rejectMove(state, "b", { type: "stay" })).toBe(
      "You need a card in front of you before you can stay."
    );
    expect(rejectMove(state, "a", { forId: "b", type: "stay" })).toBe(
      "b needs a card in front of them before they can stay."
    );
  });
});

describe("who can be the host", () => {
  it("only lets a connected person host", () => {
    expect([
      canHost({ bot: false, connected: true }),
      canHost({ bot: false, connected: false }),
      canHost({ bot: true, connected: true }),
    ]).toStrictEqual([true, false, false]);
  });

  it("passes hosting to an online person ahead of an offline one", () => {
    const state = lobby(["a", "b", "c"]);
    goOffline(state, "a");

    expect(nextHost(state)?.id).toBe("b");
  });

  it("falls back to the first offline person who is not excluded", () => {
    const state = lobby(["a", "b"]);
    goOffline(state, "a");
    goOffline(state, "b");

    expect(nextHost(state)?.id).toBe("a");
    expect(nextHost(state, "a")?.id).toBe("b");
  });

  it("never passes hosting to a bot", () => {
    const state = lobby(["a", "b"]);
    makeBot(state, "a");

    expect(nextHost(state)?.id).toBe("b");
  });

  it("passes hosting to nobody when only bots remain", () => {
    const state = lobby(["a", "b"]);
    makeBot(state, "a");
    makeBot(state, "b");

    expect(nextHost(state)).toBeNull();
  });

  it("skips the excluded player", () => {
    const state = lobby(["a", "b", "c"]);
    goOffline(state, "b");

    expect([nextHost(state, "a")?.id, nextHost(state, "c")?.id]).toStrictEqual([
      "c",
      "a",
    ]);
  });
});

describe("handing over hosting", () => {
  it("lets the host make any online human the host, in any phase", () => {
    const playing = round(
      ["a", "b", "c", "d"],
      [num(5), num(3), num(8), num(1)]
    );

    makeBot(playing, "c");
    goOffline(playing, "d");

    const between = round(["a", "b"], [num(5), num(3)]);
    stay(between, "a", random);
    stay(between, "b", random);

    const finished = round(["a", "b"], [num(5), num(3)]);
    const [leader] = finished.players;

    if (leader) {
      leader.score = 200;
    }

    stay(finished, "a", random);
    stay(finished, "b", random);

    const phases = [lobby(["a", "b"]), playing, between, finished];

    expect(
      phases.map((state) => [
        state.phase,
        availableMoves(state, "a").host.makeHost,
      ])
    ).toStrictEqual([
      ["lobby", ["b"]],
      ["playing", ["b"]],
      ["roundOver", ["b"]],
      ["gameOver", ["b"]],
    ]);
    expect(
      rejectMove(playing, "a", { playerId: "b", type: "makeHost" })
    ).toBeNull();
  });

  it("explains why someone can't be made the host", () => {
    const state = lobby(["a", "b", "c", "d"]);
    makeBot(state, "c");
    goOffline(state, "d");

    expect(rejectMove(state, "b", { playerId: "b", type: "makeHost" })).toBe(
      "Only the host can hand over hosting."
    );
    expect(rejectMove(state, "a", { playerId: "a", type: "makeHost" })).toBe(
      "You're already the host."
    );
    expect(rejectMove(state, "a", { playerId: "c", type: "makeHost" })).toBe(
      "Bots can't be the host."
    );
    expect(rejectMove(state, "a", { playerId: "d", type: "makeHost" })).toBe(
      "d is offline. Only an online player can be the host."
    );
    expect(rejectMove(state, "a", { playerId: "z", type: "makeHost" })).toBe(
      "That player already left."
    );
  });
});

describe("bots", () => {
  it("lets only the host change settings, and the winning score only in the lobby", () => {
    const state = lobby(["a", "b"]);
    expect(
      rejectMove(state, "a", { targetScore: 100, type: "configure" })
    ).toBeNull();
    expect(rejectMove(state, "b", { type: "configure" })).toBe(
      "Only the host can do that."
    );

    const playing = round(["a", "b"], [num(5), num(3)]);
    expect(rejectMove(playing, "a", { type: "configure" })).toBeNull();
    expect(
      rejectMove(playing, "a", { targetScore: 100, type: "configure" })
    ).toBe("You can only change the winning score in the lobby.");
    expect(availableMoves(playing, "a").host).toMatchObject({
      configure: true,
      setTargetScore: false,
    });
  });

  it("lets only the host add bots, and only in the lobby", () => {
    const state = lobby(["a", "b"]);

    expect(rejectMove(state, "a", { type: "addBot" })).toBeNull();
    expect(rejectMove(state, "b", { type: "addBot" })).toBe(
      "Only the host can do that."
    );

    const playing = round(["a", "b"], [num(5), num(3)]);

    expect(rejectMove(playing, "a", { type: "addBot" })).toBe(
      "You can only add bots in the lobby."
    );
  });

  it("counts bots toward the player cap", () => {
    const state = lobby(["a"]);

    for (let added = 1; added < 16; added += 1) {
      addBot(state, "a", `bot-${added}`, random);
    }

    expect(rejectMove(state, "a", { type: "addBot" })).toBe(
      "This room is full (16 players)."
    );
  });

  it("lets a lone player start a game against a bot", () => {
    const state = lobby(["a"]);
    addBot(state, "a", "bot", random);

    expect(rejectMove(state, "a", { type: "start" })).toBeNull();
  });

  it("never lets the host move for a bot", () => {
    const state = round(["a", "b"], [num(5), num(3)]);
    stay(state, "a", random);
    makeBot(state, "b");
    goOffline(state, "b");

    expect(rejectMove(state, "a", { forId: "b", type: "hit" })).toBe(
      "Bots make their own moves."
    );
  });
});

const candidateMoves = (state: MovesView) => {
  const ids = state.players.map((player) => player.id);
  const forIds = [undefined, ...ids];

  const moves: Move[] = [
    { type: "start" },
    { type: "nextRound" },
    { type: "lobby" },
    { type: "addBot" },
    { type: "configure" },
    { targetScore: 100, type: "configure" },
    ...ids.map((playerId) => ({ playerId, type: "kick" }) satisfies Move),
    ...ids.map((playerId) => ({ playerId, type: "makeHost" }) satisfies Move),
  ];

  for (const forId of forIds) {
    moves.push({ forId, type: "hit" }, { forId, type: "stay" });

    for (const targetId of ids) {
      moves.push({ forId, targetId, type: "choose" });
    }
  }

  return moves;
};

const offersPlay = (
  moves: AvailableMoves,
  viewerId: string,
  move: PlayMove & { forId?: string }
) => {
  if (move.type === "choose") {
    const { choice } = moves;

    return (
      choice !== null &&
      (choice.forId ?? viewerId) === (move.forId ?? viewerId) &&
      choice.targets.includes(move.targetId)
    );
  }

  const { turn } = moves;

  return (
    turn !== null &&
    (turn.forId ?? viewerId) === (move.forId ?? viewerId) &&
    (move.type === "hit" || turn.canStay)
  );
};

const offers = (state: MovesView, viewerId: string, move: Move) => {
  const moves = availableMoves(state, viewerId);

  switch (move.type) {
    case "hit":
    case "stay":
    case "choose": {
      return offersPlay(moves, viewerId, move);
    }

    case "kick":
    case "makeHost": {
      return moves.host[move.type].includes(move.playerId);
    }

    case "start":
    case "nextRound":
    case "lobby":
    case "addBot": {
      return moves.host[move.type];
    }

    case "configure": {
      return move.targetScore === undefined
        ? moves.host.configure
        : moves.host.setTargetScore;
    }

    default: {
      return move satisfies never;
    }
  }
};

const tables = () => {
  const turn = round(["a", "b", "c"], [num(5), num(3), num(8)]);

  const offlineTurn = round(["a", "b"], [num(5), num(3)]);
  stay(offlineTurn, "a", random);
  goOffline(offlineTurn, "b");

  const choice = round(["a", "b", "c"], [num(5), num(3), num(8)]);
  stay(choice, "a", random);
  rig(choice, [freeze()]);
  hit(choice, "b", random);

  const offlineChoice = structuredClone(choice);
  goOffline(offlineChoice, "b");

  const roundOver = round(["a", "b"], [num(5), num(3)]);
  stay(roundOver, "a", random);
  stay(roundOver, "b", random);

  const gameOver = structuredClone(roundOver);
  gameOver.phase = "gameOver";

  const botTurn = round(["a", "b"], [num(5), num(3)]);
  stay(botTurn, "a", random);
  makeBot(botTurn, "b");

  const noCards = round(["a", "b"], [num(5), num(3)]);
  noCards.players[0]?.hand.splice(0);

  const mixedLobby = lobby(["a", "b", "c", "d"]);
  makeBot(mixedLobby, "c");
  goOffline(mixedLobby, "d");

  return {
    botTurn,
    choice,
    gameOver,
    lobby: lobby(["a", "b"]),
    lonelyLobby: lobby(["a"]),
    mixedLobby,
    noCards,
    offlineChoice,
    offlineTurn,
    roundOver,
    turn,
  };
};

describe("available moves and rejected moves", () => {
  it.each(Object.entries(tables()))(
    "agree on every move at a table with %s",
    (_name, state) => {
      const disagreements: string[] = [];

      for (const viewer of state.players) {
        for (const move of candidateMoves(state)) {
          const offered = offers(state, viewer.id, move);
          const allowed = rejectMove(state, viewer.id, move) === null;

          if (offered !== allowed) {
            disagreements.push(
              `${viewer.id} ${JSON.stringify(move)}: offered ${offered}, allowed ${allowed}`
            );
          }
        }
      }

      expect(disagreements).toStrictEqual([]);
    }
  );
});
