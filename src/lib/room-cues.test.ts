import { describe, expect, it } from "vite-plus/test";

import { addPlayer, createGame } from "../game/engine";
import type { GameEvent } from "../game/game-events";
import { toRoomView } from "../game/protocol";
import type { RoomView } from "../game/protocol";
import { readRoomFeedback } from "./room-cues";

const LOGGED_AT = Date.now();

const game = createGame();

addPlayer(game, "me", "Me", 1);

addPlayer(game, "opponent", "Opp", 1);

const before: RoomView = {
  ...toRoomView("ABCDE", game),
  drawSeq: 10,
  log: [
    {
      at: LOGGED_AT,
      event: {
        by: { kind: "player" },
        player: { id: "me", name: "Me" },
        points: 5,
        type: "stayed",
      },
      game: 1,
      id: 7,
      round: 1,
    },
  ],
  phase: "playing",
  round: 1,
  turnId: "opponent",
};

describe(readRoomFeedback, () => {
  it("reports a newly revealed card", () => {
    expect(
      readRoomFeedback(before, { ...before, drawSeq: 11, turnId: "me" }, "me")
        .table
    ).toBe("reveal");
    expect(
      readRoomFeedback(
        before,
        { ...before, drawSeq: 11, turnId: "me" },
        "opponent"
      ).table
    ).toBe("reveal");
  });

  it("prioritizes a bust over a reveal and a win over a bust", () => {
    const bust: RoomView = {
      ...before,
      drawSeq: 11,
      log: [
        ...before.log,
        {
          at: LOGGED_AT,
          event: {
            card: 4,
            player: { id: "opponent", name: "Opp" },
            type: "busted",
          },
          game: 1,
          id: 8,
          round: 1,
        },
      ],
    };

    expect(readRoomFeedback(before, bust, "me", new Set(["bust"])).table).toBe(
      "bust"
    );
    expect(
      readRoomFeedback(
        before,
        {
          ...bust,
          phase: "gameOver",
          winner: { id: "me", name: "Me", points: 205 },
        },
        "me",
        new Set(["bust"])
      )
    ).toMatchObject({ finale: "win", table: null });
  });

  it.each([
    {
      by: { id: "opponent", name: "Opp" },
      card: "freeze",
      target: { id: "me", name: "Me" },
      type: "actionAssigned",
    },
  ] satisfies GameEvent[])(
    "keeps delayed $type from replaying a deal cue",
    (event) => {
      const after: RoomView = {
        ...before,
        log: [
          ...before.log,
          { at: LOGGED_AT, event, game: 1, id: 8, round: 1 },
        ],
      };

      expect(readRoomFeedback(before, after, "me").table).toBeNull();
    }
  );

  it("plays the losing cue only at a seat that did not win", () => {
    const over: RoomView = {
      ...before,
      phase: "gameOver",
      winner: { id: "opponent", name: "Opp", points: 205 },
    };

    expect({
      loser: readRoomFeedback(before, over, "me").finale,
      spectator: readRoomFeedback(before, over, null).finale,
      winner: readRoomFeedback(before, over, "opponent").finale,
    }).toStrictEqual({ loser: "lose", spectator: "win", winner: "win" });
  });

  it("plays a message sound for other players' chat, not your own", () => {
    const chat: RoomView = {
      ...before,
      log: [
        ...before.log,
        {
          at: LOGGED_AT,
          from: { avatar: 1, id: "opponent", name: "Opp" },
          game: 1,
          id: 8,
          round: 1,
          text: "gl",
        },
      ],
    };

    expect(readRoomFeedback(before, chat, "me").chat).toBe("message");
    expect(readRoomFeedback(before, chat, "opponent").chat).toBeNull();
  });
});
