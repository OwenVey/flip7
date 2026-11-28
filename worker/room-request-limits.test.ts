// oxlint-disable landmines-structure/colocated-tests -- The game supplies player fixtures for the Worker request limits.
import { describe, expect, it } from "vitest";

import { addPlayer } from "../src/game/engine";
import { newStoredRoom } from "../src/game/room";
import { createRoomRequestLimits } from "./room-request-limits";

describe(createRoomRequestLimits, () => {
  it("limits chat and reactions separately for each player across seats", () => {
    const { game } = newStoredRoom("ABCDE", 0);
    addPlayer(game, "ana", "Ana", 1);
    addPlayer(game, "ben", "Ben", 2);
    const [ana, ben] = game.players;
    const limits = createRoomRequestLimits();

    for (let count = 0; count < 4; count += 1) {
      expect(limits.exceeded("chat", "ana-tab", true, ana, 0)).toBeNull();
    }

    expect(limits.exceeded("chat", "ana-other-tab", true, ana, 1)).toBe("chat");
    expect(limits.exceeded("chat", "ben-tab", true, ben, 1)).toBeNull();

    for (let count = 0; count < 12; count += 1) {
      expect(limits.exceeded("react", "ana-tab", true, ana, 1)).toBeNull();
    }

    expect(limits.exceeded("react", "ana-tab", true, ana, 2)).toBe("react");
    expect(limits.exceeded("hit", "ana-tab", true, ana, 2)).toBeNull();
    expect([
      limits.exceeded("chat", "ana-tab", true, ana, 5000),
      limits.exceeded("react", "ana-tab", true, ana, 5001),
    ]).toStrictEqual([null, null]);
  });

  it("limits snapshots on one connection while allowing admission on a reconnect", () => {
    const limits = createRoomRequestLimits();

    for (let count = 0; count < 3; count += 1) {
      expect(limits.exceeded("sync", "old-tab", true, undefined, 0)).toBeNull();
    }

    expect([
      limits.exceeded("sync", "old-tab", true, undefined, 1),
      limits.exceeded("watch", "old-tab", true, undefined, 1),
      limits.exceeded("join", "old-tab", true, undefined, 1),
    ]).toStrictEqual(["sync", "sync", "sync"]);
    expect(limits.exceeded("join", "new-tab", false, undefined, 1)).toBeNull();
    expect(limits.exceeded("sync", "new-tab", true, undefined, 1)).toBeNull();
  });
});
