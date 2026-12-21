import { describe, expect, it } from "vite-plus/test";

import { addBot, addPlayer, createGame, startGame, stay } from "./engine";
import { waitingOn as waitingOnPlayer } from "./moves";
import {
  ABSENT_GRACE_MS,
  BOT_DELAY_MS,
  FAST_BOT_DELAY_MS,
  HOST_GRACE_MS,
  IDLE_EXPIRY_MS,
  nextAlarmAt,
  runTimers,
  syncTimers,
} from "./timers";
import type { RoomTimers } from "./timers";

const random = () => 0.5;
const START = 1_000_000;

const room = (names: string[], playing = false) => {
  const game = createGame();

  for (const name of names) {
    addPlayer(game, name, name, 1);
  }

  if (playing) {
    startGame(game, names[0] ?? "", random);
  }

  const timers: RoomTimers = {
    botTurn: null,
    game,
    hostLeftAt: null,
    lastActiveAt: START,
    stall: null,
  };

  return timers;
};

const goOffline = (timers: RoomTimers, id: string) => {
  const player = timers.game.players.find((candidate) => candidate.id === id);

  if (player) {
    player.connected = false;
  }
};

const humanAgainstBotWaitingOnBot = () => {
  const timers = room(["a"]);
  addBot(timers.game, "a", "bot", random);
  syncTimers(timers, START);
  startGame(timers.game, "a", random);

  if (waitingOnPlayer(timers.game)?.playerId === "a") {
    stay(timers.game, "a", random);
  }

  return timers;
};

describe("room timers", () => {
  it("hands the host to someone online after the grace period", () => {
    const timers = room(["a", "b"]);
    goOffline(timers, "a");
    syncTimers(timers, START);

    expect(nextAlarmAt(timers)).toBe(START + HOST_GRACE_MS);

    const result = runTimers(timers, START + HOST_GRACE_MS, random, true);

    expect(result.changed).toBeTruthy();
    expect(timers.game.hostId).toBe("b");
    expect(timers.game.log.at(-1)).toMatchObject({
      event: { how: "auto", type: "hostChanged" },
    });

    syncTimers(timers, START + HOST_GRACE_MS);

    expect(timers.hostLeftAt).toBeNull();
  });

  it("plays for an offline player the game is waiting on", () => {
    const timers = room(["a", "b"], true);
    const waitingOn = timers.game.turnId ?? "";
    goOffline(timers, waitingOn);
    syncTimers(timers, START);

    expect(timers.stall).toStrictEqual({ playerId: waitingOn, since: START });

    const due = START + ABSENT_GRACE_MS;
    runTimers(timers, due - 1, random, true);

    expect(timers.game.turnId).toBe(waitingOn);
    expect(runTimers(timers, due, random, true).changed).toBeTruthy();
    expect(timers.game.turnId).not.toBe(waitingOn);
    expect(timers.stall).toBeNull();
  });

  it("waits a fixed time before a bot's move", () => {
    const timers = humanAgainstBotWaitingOnBot();

    expect(waitingOnPlayer(timers.game)?.playerId).toBe("bot");

    syncTimers(timers, START);
    const due = START + BOT_DELAY_MS;

    expect(timers.botTurn).toStrictEqual({ at: due, playerId: "bot" });
    expect(nextAlarmAt(timers)).toBe(due);
  });

  it("waits less before a bot's move once the host speeds bots up", () => {
    const timers = humanAgainstBotWaitingOnBot();
    timers.game.settings = {
      botSpeed: "fast",
      locked: false,
      targetScore: 200,
    };

    syncTimers(timers, START);

    expect(timers.botTurn).toStrictEqual({
      at: START + FAST_BOT_DELAY_MS,
      playerId: "bot",
    });
  });

  it("makes the bot's move once its wait is up", () => {
    const timers = humanAgainstBotWaitingOnBot();
    syncTimers(timers, START);
    const due = timers.botTurn?.at ?? 0;

    expect(runTimers(timers, due - 1, random, true).changed).toBeFalsy();
    expect(runTimers(timers, due, random, true).changed).toBeTruthy();
    expect(timers.botTurn).toBeNull();
  });

  it("clears an already scheduled bot move when the last human goes offline", () => {
    const timers = humanAgainstBotWaitingOnBot();
    syncTimers(timers, START);

    expect(timers.botTurn).not.toBeNull();

    goOffline(timers, "a");
    syncTimers(timers, START + 1);

    expect(timers.botTurn).toBeNull();
    expect(timers.stall).toBeNull();
    expect(nextAlarmAt(timers)).toBe(START + IDLE_EXPIRY_MS);
  });
});
