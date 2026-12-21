import { describe, expect, it } from "vite-plus/test";

import {
  dealRound as round,
  freeze,
  num,
  random,
  rig,
} from "../test/deal-game";
import { addBot, addPlayer, createGame, hit, stay } from "./engine";
import type { GameState } from "./engine";
import { availableMoves, nextHost, rejectMove } from "./moves";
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

describe(rejectMove, () => {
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

  it("rejects phase-mismatched hit, nextRound, and lobby moves", () => {
    expect(rejectMove(lobby(["a", "b"]), "a", { type: "hit" })).toBe(
      "No round is being played."
    );

    const playing = round(["a", "b"], [num(5), num(3)]);

    expect(rejectMove(playing, "a", { type: "nextRound" })).toBe(
      "The round isn't over yet."
    );
    expect(rejectMove(playing, "a", { type: "lobby" })).toBe(
      "Finish the game first."
    );
  });
});

describe("who can be the host", () => {
  it("falls back to the first offline person who is not excluded", () => {
    const state = lobby(["a", "b"]);
    goOffline(state, "a");
    goOffline(state, "b");

    expect(nextHost(state)?.id).toBe("a");
    expect(nextHost(state, "a")?.id).toBe("b");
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
  const choice = round(["a", "b", "c"], [num(5), num(3), num(8)]);
  stay(choice, "a", random);
  rig(choice, [freeze()]);
  hit(choice, "b", random);

  const offlineChoice = structuredClone(choice);
  goOffline(offlineChoice, "b");

  return {
    offlineChoice,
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
