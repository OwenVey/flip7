import { describe, expect, it, vi } from "vite-plus/test";

import { closesOf, framesOf, isMessage } from "../test/room-adapters";
import type { Delivery } from "../test/room-adapters";
import {
  harness,
  messagesIn,
  random,
  START,
  welcomeIn,
} from "../test/room-harness";
import type { Harness, Traffic } from "../test/room-harness";
import type { Card } from "./cards";
import type { DealEvent } from "./deal-events";
import {
  DEAL_HISTORY_LIMIT,
  MAX_PLAYERS,
  nextRound,
  startGame,
} from "./engine";
import { isChat } from "./game-log";
import type { LogEntry } from "./game-log";
import { MAX_SPECTATORS } from "./moves";
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_STALE_MS,
  PROTOCOL_VERSION,
  ROOM_BUSY_CLOSE_CODE,
  ROOM_MISSING_CLOSE_CODE,
  ROOM_REMOVED_CLOSE_CODE,
  TYPING_RELAY_MS,
  VISITOR_EXPIRED_CLOSE_CODE,
} from "./protocol";
import type { StateMessage } from "./protocol";
import { MAX_CONNECTIONS, MAX_VISITORS } from "./room-admission";
import { REQUEST_LIMIT_WINDOW_MS } from "./room-request-limits";
import {
  ABSENT_GRACE_MS,
  HOST_GRACE_MS,
  IDLE_EXPIRY_MS,
  VISITOR_EXPIRY_MS,
} from "./timers";

const num = (id: number, value: number) =>
  ({ id, kind: "number", value }) satisfies Card;

const requestId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const statesIn = (deliveries: Delivery[]) =>
  messagesIn(deliveries).filter(
    (message): message is StateMessage => message.type === "state"
  );

const stateTo = (seen: Traffic, id: string) => {
  const state = statesIn(seen[id] ?? []).at(-1);

  if (!state) {
    throw new Error(`Expected ${id} to receive the table`);
  }

  return state;
};

const latestState = (h: Harness, id: string) => {
  const state = statesIn(h.socket(id).deliveries).at(-1);

  if (!state) {
    throw new Error(`Expected ${id} to have the table`);
  }

  return state;
};

const repliesTo = (seen: Traffic, id: string) =>
  messagesIn(seen[id] ?? []).filter(
    (message) => message.type !== "state" && message.type !== "preview"
  );

const typesTo = (seen: Traffic, id: string) =>
  (seen[id] ?? []).map((delivery) =>
    isMessage(delivery) ? delivery.type : `close ${delivery.close}`
  );

const logEvents = (entries: LogEntry[]) =>
  entries.flatMap((entry) => (isChat(entry) ? [] : [entry.event]));

const player = (h: Harness, id: string) => {
  const found = h
    .stored()
    .game.players.find((candidate) => candidate.id === id);

  if (!found) {
    throw new Error(`No player ${id}`);
  }

  return found;
};

const typingRelays = async () => {
  const h = await harness();
  await h.join("ana-tab", "Ana");
  await h.join("ben-tab", "Ben");

  const relayed = async (...changes: boolean[]) => {
    const seen: boolean[] = [];

    for (const active of changes) {
      const step = await h.send("ana-tab", { active, type: "typing" });

      for (const message of messagesIn(step["ben-tab"] ?? [])) {
        if (message.type === "typing") {
          seen.push(message.active);
        }
      }
    }

    return seen;
  };

  return { h, relayed };
};

const roundWhereHostMovesFirst = async () => {
  const h = await harness();
  const ana = await h.join("ana-tab", "Ana");
  const ben = await h.join("ben-tab", "Ben");

  await h.edit(({ game }) => {
    startGame(game, ana.playerId, random);
    game.phase = "roundOver";
    game.round = 0;
    game.dealerIndex = 0;
    game.deck = [num(901, 5), num(902, 3)].toReversed();
    nextRound(game, ana.playerId, random);
  });

  return { ana, ben, h };
};

describe("joining a room", () => {
  it("seats a player with the avatar they picked", async () => {
    const h = await harness();
    const { playerId } = await h.join("tab", "Ana", undefined, 7);

    expect(player(h, playerId).avatar).toBe(7);
  });

  it("welcomes an already seated tab again without adding a player", async () => {
    const h = await harness();
    const first = await h.join("tab", "Ana");

    await expect(h.join("tab", "Someone")).resolves.toMatchObject({
      playerId: first.playerId,
    });
    await expect(h.join("tab", "Ana", first.token)).resolves.toStrictEqual(
      first
    );
    expect(h.stored().game.players).toHaveLength(1);
  });
});

describe("commands", () => {
  it("reuses retained log entry sizes across chat commands", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.send("ana-tab", { text: "first message", type: "chat" });
    const first = JSON.stringify(h.stored().game.log.at(-1));
    const encode = vi.spyOn(TextEncoder.prototype, "encode");

    try {
      await h.send("ana-tab", { text: "second message", type: "chat" });
      const second = JSON.stringify(h.stored().game.log.at(-1));

      expect(second).not.toBe(first);
      expect(encode).toHaveBeenCalledWith(second);
      expect(encode).not.toHaveBeenCalledWith(first);
    } finally {
      encode.mockRestore();
    }
  });

  it("answers a message it can't read and ignores binary frames", async () => {
    const h = await harness();
    h.connect("tab");

    const garbled = await h.traffic(async () => {
      await h.room().receive("tab", "{");
    });

    const binary = await h.traffic(async () => {
      await h.room().receive("tab", new Uint8Array([1, 2, 3]));
    });

    expect([garbled, binary]).toStrictEqual([
      { tab: [{ message: "That message wasn't understood.", type: "error" }] },
      {},
    ]);
  });

  it("keeps typing visible when one Seat sends a chat and another is still typing", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    await h.join("ana-phone", "", ana.token);

    await h.send("ana-tab", { active: true, type: "typing" });
    await h.send("ana-phone", { active: true, type: "typing" });

    expect(
      typesTo(await h.send("ana-tab", { text: "hi", type: "chat" }), "ben-tab")
    ).toStrictEqual(["state"]);
    await expect(
      h.send("ana-phone", { active: false, type: "typing" })
    ).resolves.toStrictEqual({
      "ben-tab": [{ active: false, playerId: ana.playerId, type: "typing" }],
    });
  });

  it("keeps the typing relay cooldown across a chat send", async () => {
    const { h, relayed } = await typingRelays();

    await expect(relayed(true, true)).resolves.toStrictEqual([true]);

    h.advance(TYPING_RELAY_MS);
    await expect(relayed(true)).resolves.toStrictEqual([true]);

    await h.send("ana-tab", { text: "hi", type: "chat" });
    await expect(relayed(true)).resolves.toStrictEqual([]);

    h.advance(TYPING_RELAY_MS);
    await expect(relayed(true)).resolves.toStrictEqual([true]);
  });
});

describe("the Move sequence", () => {
  it("confirms a retried move that already counted without playing it again", async () => {
    const { ana, h } = await roundWhereHostMovesFirst();
    await h.edit(({ game }) => {
      game.deck = [num(903, 7), num(904, 8)];
    });

    const hit = {
      moveSeq: h.stored().game.moveSeq,
      requestId: requestId(1),
      type: "hit",
    } as const;

    await h.send("ana-tab", hit);
    const before = h.stored();
    const retried = await h.send("ana-tab", hit);

    expect(retried).toStrictEqual({
      "ana-tab": [{ requestId: requestId(1), type: "accepted" }],
    });
    expect(h.stored()).toStrictEqual(before);
    expect(player(h, ana.playerId).hand).toHaveLength(2);
  });

  it("advances to the next round on nextRound and echoes requestId on rejected commands", async () => {
    const { h } = await roundWhereHostMovesFirst();

    const rejected = await h.send("ana-tab", {
      requestId: requestId(1),
      type: "nextRound",
    });

    expect(repliesTo(rejected, "ana-tab")).toStrictEqual([
      {
        message: "The round isn't over yet.",
        requestId: requestId(1),
        stale: false,
        type: "rejected",
      },
    ]);

    await h.send("ana-tab", { type: "stay" });
    await h.send("ben-tab", { type: "stay" });
    expect(h.stored().game.phase).toBe("roundOver");

    await h.send("ana-tab", { type: "nextRound" });
    expect(h.stored().game.round).toBe(2);
    expect(h.stored().game.phase).toBe("playing");
  });
});

describe("request limits", () => {
  it("limits chat for each player across their Seats", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ana-phone", "", ana.token);
    await h.join("ben-tab", "Ben");

    for (const text of ["One", "Two", "Three", "Four"]) {
      await h.send("ana-tab", { text, type: "chat" });
    }

    await expect(
      h.send("ana-phone", { text: "Five", type: "chat" })
    ).resolves.toStrictEqual({
      "ana-phone": [
        {
          message:
            "You're sending messages too quickly. Try again in a moment.",
          type: "error",
        },
      ],
    });
    expect(
      typesTo(await h.send("ben-tab", { text: "Hi", type: "chat" }), "ben-tab")
    ).toStrictEqual(["state"]);

    h.advance(REQUEST_LIMIT_WINDOW_MS);
    expect(
      typesTo(await h.send("ana-tab", { text: "Six", type: "chat" }), "ana-tab")
    ).toStrictEqual(["state"]);
  });

  it("quotes the request when it limits a reaction", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.send("ana-tab", { text: "hello", type: "chat" });
    const messageId = h.stored().game.logSeq;

    for (let count = 0; count < 12; count += 1) {
      await h.send("ana-tab", { emoji: null, messageId, type: "react" });
    }

    const seen = await h.send("ana-tab", {
      emoji: "🎉",
      messageId,
      requestId: requestId(1),
      type: "react",
    });

    expect(seen).toStrictEqual({
      "ana-tab": [
        {
          message: "You're reacting too quickly. Try again in a moment.",
          requestId: requestId(1),
          stale: false,
          type: "rejected",
        },
      ],
    });
  });

  it("closes a connection that asks for the table too often and settles its departure, then admits a fresh one", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");

    await h.send("ana-tab", { type: "sync" });
    await h.send("ana-tab", { type: "sync" });
    await h.send("ana-tab", { type: "watch" });
    await h.send("ana-tab", { type: "sync" });

    expect(closesOf(h.socket("ana-tab"))).toStrictEqual([1013]);
    expect(player(h, ana.playerId).connected).toBeFalsy();
    expect(latestState(h, "ben-tab").room.players[0]?.connected).toBeFalsy();
    await h.closed("ana-tab");
    await expect(h.join("ana-tab-2", "", ana.token)).resolves.toMatchObject({
      playerId: ana.playerId,
    });
  });
});

describe("evicting a player", () => {
  it("closes every Seat of a kicked player after accepting the kick", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");
    await h.join("ben-phone", "", ben.token);

    const seen = await h.send("ana-tab", {
      playerId: ben.playerId,
      requestId: requestId(1),
      type: "kick",
    });

    expect(seen["ana-tab"]).toMatchObject([
      { type: "state" },
      { requestId: requestId(1), type: "accepted" },
    ]);

    for (const tab of ["ben-tab", "ben-phone"]) {
      expect(seen[tab]).toStrictEqual([
        expect.objectContaining({ type: "preview" }),
        { close: ROOM_REMOVED_CLOSE_CODE, reason: "kicked" },
      ]);
    }

    expect(h.admission("ben-tab")).toBe("retired");
    expect(Object.hasOwn(h.stored().tokens, ben.playerId)).toBeFalsy();
  });

  it("forgets a player who leaves, without recording the leave", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");

    const seen = await h.send("ben-tab", {
      requestId: requestId(1),
      type: "leave",
    });

    expect(seen["ben-tab"]?.at(-1)).toStrictEqual({
      close: ROOM_REMOVED_CLOSE_CODE,
      reason: "left",
    });
    expect(Object.hasOwn(h.stored().receipts, ben.playerId)).toBeFalsy();
    expect(Object.hasOwn(h.stored().tokens, ben.playerId)).toBeFalsy();
  });

  it.each([
    {
      evict: async (h: Harness) => await h.send("ben-tab", { type: "leave" }),
      how: "leave",
      watching: null,
    },
  ])(
    "forgets the token and receipts and closes every other Seat on $how",
    async ({ evict, watching }) => {
      const h = await harness();
      await h.join("ana-tab", "Ana");
      const ben = await h.join("ben-tab", "Ben");
      await h.join("ben-phone", "", ben.token);
      await h.edit((saved) => {
        saved.receipts[ben.playerId] = [requestId(9)];
      });

      await evict(h);

      expect({
        admissions: ["ben-tab", "ben-phone"].map((id) => h.admission(id)),
        receipts: Object.hasOwn(h.stored().receipts, ben.playerId),
        token: Object.hasOwn(h.stored().tokens, ben.playerId),
      }).toStrictEqual({
        admissions: ["ben-tab", "ben-phone"].map((id) =>
          id === watching ? { watchedAt: START } : "retired"
        ),
        receipts: false,
        token: false,
      });

      h.connect("ben-return");

      const rejoined = await h.send("ben-return", {
        name: "",
        token: ben.token,
        type: "join",
      });

      expect(messagesIn(rejoined["ben-return"] ?? [])).toContainEqual({
        message: "Enter a name to join.",
        type: "error",
      });
    }
  );
});

describe("handing over hosting", () => {
  it("lets the host hand hosting to another player without closing anyone's Seat", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");

    const seen = await h.send("ana-tab", {
      playerId: ben.playerId,
      requestId: requestId(1),
      type: "makeHost",
    });

    expect(repliesTo(seen, "ana-tab")).toStrictEqual([
      { requestId: requestId(1), type: "accepted" },
    ]);
    expect(typesTo(seen, "ben-tab")).toStrictEqual(["state"]);
    expect(h.stored().game.hostId).toBe(ben.playerId);
  });
});

describe("presence", () => {
  it("drops a Seat that stops pinging and marks the player offline", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");
    h.advance(HEARTBEAT_STALE_MS);
    h.ping("ana-tab");

    const seen = await h.alarm();

    expect(seen["ben-tab"]).toStrictEqual([
      { close: 1001, reason: "Heartbeat timed out" },
    ]);
    expect(stateTo(seen, "ana-tab").room.players[1]?.connected).toBeFalsy();
    expect(player(h, ben.playerId).connected).toBeFalsy();
  });

  it("marks players offline whose Seats didn't survive hibernation", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    h.net.vanish("ana-tab");

    expect(typesTo(await h.restart(), "ben-tab")).toStrictEqual(["state"]);
    expect(player(h, ana.playerId).connected).toBeFalsy();
    await expect(h.restart()).resolves.toStrictEqual({});
  });
});

describe("clocks", () => {
  it("restarts the stall when the host moves for an offline player the game waits on again", async () => {
    const { ben, h } = await roundWhereHostMovesFirst();
    await h.send("ana-tab", { type: "stay" });
    await h.closed("ben-tab");
    expect(h.stored().stall?.since).toBe(START);

    h.advance(HOST_GRACE_MS);
    h.ping("ana-tab");
    await h.edit(({ game }) => {
      game.deck = [num(903, 7)];
    });
    await h.send("ana-tab", { forId: ben.playerId, type: "hit" });

    expect(h.stored().game.turnId).toBe(ben.playerId);
    expect(h.stored().stall).toStrictEqual({
      playerId: ben.playerId,
      since: h.now(),
    });

    h.advance(ABSENT_GRACE_MS - HOST_GRACE_MS);
    h.ping("ana-tab");
    await h.alarm();
    expect(player(h, ben.playerId).hand).toHaveLength(2);
    expect(h.stored().game.turnId).toBe(ben.playerId);
  });

  it("does not extend idle expiry for rejected requests", async () => {
    const h = await harness();
    await h.join("host", "Host");
    await h.send("host", { locked: true, type: "configure" });
    await h.closed("host");
    h.advance(IDLE_EXPIRY_MS - 1);
    h.connect("visitor");

    await h.send("visitor", {
      name: "Visitor",
      token: crypto.randomUUID(),
      type: "join",
    });
    await h.send("visitor", { text: "Hello", type: "chat" });
    await h.send("visitor", { type: "start" });
    await h.send("visitor", { type: "watch" });
    await h.send("visitor", { type: "sync" });

    expect(h.stored().lastActiveAt).toBe(START);
    h.advance(1);
    const expired = await h.alarm();

    expect(h.exists()).toBeFalsy();
    expect(h.store.record()).toBeNull();
    expect(expired).toStrictEqual({
      visitor: [{ close: ROOM_MISSING_CLOSE_CODE, reason: "Room closed" }],
    });
  });
});

describe("bots", () => {
  it("plays the bot's moves from the alarm", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.send("ana-tab", { type: "addBot" });
    await h.send("ana-tab", { type: "start" });

    if (h.stored().game.turnId === ana.playerId) {
      await h.send("ana-tab", { type: "stay" });
    }

    const due = h.stored().botTurn?.at ?? 0;
    const logged = h.stored().game.log.length;
    h.advance(due - h.now());
    h.ping("ana-tab");

    expect(typesTo(await h.alarm(), "ana-tab")).toStrictEqual(["state"]);
    expect(h.stored().game.log.length).toBeGreaterThan(logged);
  });
});

describe("room settings", () => {
  it("lets the host change settings, and tells the table", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");

    const seen = await h.send("ana-tab", {
      botSpeed: "fast",
      requestId: requestId(1),
      targetScore: 100,
      type: "configure",
    });

    expect(repliesTo(seen, "ana-tab")).toStrictEqual([
      { requestId: requestId(1), type: "accepted" },
    ]);
    expect(stateTo(seen, "ben-tab").room.settings).toStrictEqual({
      botSpeed: "fast",
      locked: false,
      targetScore: 100,
    });
    expect(logEvents(h.stored().game.log)).toContainEqual({
      targetScore: 100,
      type: "targetScoreSet",
    });
  });
});

describe("sending the log", () => {
  it("keeps offline players' reactions until they are evicted", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");
    await h.send("ana-tab", { text: "hello", type: "chat" });
    const messageId = h.stored().game.logSeq;
    await h.send("ana-tab", { emoji: "❤️", messageId, type: "react" });
    await h.send("ben-tab", { emoji: "🎉", messageId, type: "react" });
    await h.send("ana-tab", { text: "another message", type: "chat" });
    const secondId = h.stored().game.logSeq;
    await h.send("ben-tab", {
      emoji: "🎉",
      messageId: secondId,
      type: "react",
    });

    expect(
      stateTo(await h.closed("ben-tab"), "ana-tab").room.reactions
    ).toStrictEqual({
      [messageId]: { [ana.playerId]: "❤️", [ben.playerId]: "🎉" },
      [secondId]: { [ben.playerId]: "🎉" },
    });

    const kicked = await h.send("ana-tab", {
      playerId: ben.playerId,
      type: "kick",
    });

    expect(stateTo(kicked, "ana-tab").room.reactions).toStrictEqual({
      [messageId]: { [ana.playerId]: "❤️" },
    });
    expect(h.stored().game.chatReactions.has(secondId)).toBeFalsy();
  });
});

const drawn = (seq: number, id: number) =>
  ({
    card: num(id, 4),
    flip: null,
    result: { kind: "kept" },
    playerId: "id-1",
    seq,
    type: "draw",
  }) satisfies DealEvent;

const drawQuietly = async (h: Harness, count: number) =>
  await h.edit(({ game }) => {
    for (let index = 0; index < count; index += 1) {
      game.drawSeq += 1;
      game.dealSeq += 1;
      game.dealHistory = [
        ...game.dealHistory,
        drawn(game.dealSeq, 5000 + game.drawSeq),
      ].slice(-DEAL_HISTORY_LIMIT);
    }
  });

describe("sending Deal playback history", () => {
  it("broadcasts only the draws made since the last broadcast", async () => {
    const { h } = await roundWhereHostMovesFirst();
    await h.send("ana-tab", { text: "ready", type: "chat" });
    const { dealSeq: before, drawSeq } = h.stored().game;
    await h.edit(({ game }) => {
      game.deck = [num(903, 8)];
    });

    const sent = stateTo(await h.send("ana-tab", { type: "hit" }), "ben-tab");

    expect(sent.lists.dealHistory).toStrictEqual({
      after: before,
      entries: [
        expect.objectContaining({ card: num(903, 8), seq: before + 1 }),
      ],
      first: h.stored().game.dealHistory[0]?.seq,
      seq: before + 1,
    });
    expect(sent.room).not.toHaveProperty("dealHistory");
    expect(sent.room.drawSeq).toBe(drawSeq + 1);
  });

  it("sends every kept draw when more were made than it keeps", async () => {
    const { h } = await roundWhereHostMovesFirst();
    await h.send("ana-tab", { text: "one", type: "chat" });
    await drawQuietly(h, DEAL_HISTORY_LIMIT + 1);

    const sent = stateTo(
      await h.send("ana-tab", { text: "two", type: "chat" }),
      "ben-tab"
    );

    expect(sent.lists.dealHistory.after).toBeNull();
    expect(sent.lists.dealHistory.entries).toStrictEqual(
      h.stored().game.dealHistory
    );
    expect(sent.lists.dealHistory.entries).toHaveLength(DEAL_HISTORY_LIMIT);
  });
});

const keepPinging = async (h: Harness, ids: string[], ms: number) => {
  const closes: Traffic = {};

  for (let elapsed = 0; elapsed < ms; elapsed += HEARTBEAT_INTERVAL_MS) {
    h.advance(HEARTBEAT_INTERVAL_MS);

    for (const id of ids) {
      h.ping(id);
    }

    Object.assign(closes, await h.alarm());
  }

  return closes;
};

describe("Visitors and the connection limit", () => {
  it("sets the alarm for a Visitor and closes one that goes quiet", async () => {
    const h = await harness();
    await h.connectSettled("visitor");

    expect(h.store.alarm()).toBe(START + HEARTBEAT_STALE_MS);

    h.advance(HEARTBEAT_STALE_MS);

    await expect(h.alarm()).resolves.toStrictEqual({
      visitor: [{ close: 1001, reason: "Heartbeat timed out" }],
    });
    expect(h.store.alarm()).toBe(START + IDLE_EXPIRY_MS);
  });

  it("closes a Visitor when saving its expiry alarm fails", async () => {
    const h = await harness();
    h.store.fail("save");

    const visitor = await h.connectSettled("visitor");

    expect(closesOf(visitor)).toStrictEqual([1011]);
  });

  it("closes a pinging Visitor that doesn't join or watch in time, and nobody admitted", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.connectSettled("guest");
    await h.send("guest", { type: "watch" });
    await h.connectSettled("visitor");

    const seen = await keepPinging(
      h,
      ["ana-tab", "guest", "visitor"],
      VISITOR_EXPIRY_MS - HEARTBEAT_INTERVAL_MS
    );

    expect(seen).toStrictEqual({});
    expect(h.store.alarm()).toBe(START + VISITOR_EXPIRY_MS);

    h.advance(HEARTBEAT_INTERVAL_MS);
    h.ping("ana-tab");
    h.ping("guest");
    h.ping("visitor");

    await expect(h.alarm()).resolves.toStrictEqual({
      visitor: [
        {
          close: VISITOR_EXPIRED_CLOSE_CODE,
          reason: "Join or watch to stay connected",
        },
      ],
    });
    await keepPinging(h, ["ana-tab", "guest"], VISITOR_EXPIRY_MS);
    expect([
      ...closesOf(h.socket("ana-tab")),
      ...closesOf(h.socket("guest")),
    ]).toStrictEqual([]);
  });

  it("makes room for a new connection by closing the longest-waiting Visitor", async () => {
    const h = await harness();

    for (let index = 0; index < MAX_VISITORS; index += 1) {
      h.connect(`visitor-${index}`);
      h.advance(1);
    }

    expect(framesOf(h.connect("late"))).toMatchObject([{ type: "preview" }]);
    expect(h.net.all().flatMap((socket) => closesOf(socket))).toStrictEqual([
      ROOM_BUSY_CLOSE_CODE,
    ]);
    expect(closesOf(h.socket("visitor-0"))).toStrictEqual([
      ROOM_BUSY_CLOSE_CODE,
    ]);
  });

  it("protects a token rejoin from new Visitors while its Seat is being saved", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.closed("ana-tab");

    for (let index = 0; index < MAX_VISITORS; index += 1) {
      await h.connectSettled(`visitor-${index}`);
      h.advance(1);
    }

    const held = h.store.holdWrites();
    const returning = h.net.open("ana-return", h.now());
    const rejoin = h.room().connect(returning.id, PROTOCOL_VERSION, ana.token);
    await held.started;

    try {
      for (let index = 0; index < MAX_VISITORS; index += 1) {
        h.advance(1);
        h.connect(`new-visitor-${index}`);
      }

      expect(closesOf(returning)).toStrictEqual([]);
    } finally {
      held.release();
    }

    await rejoin;

    expect(welcomeIn(returning.deliveries)).toMatchObject({
      playerId: ana.playerId,
    });
    expect(player(h, ana.playerId).connected).toBeTruthy();
  });

  it("closes a Spectator when the last Visitor slot fills while stopWatching saves", async () => {
    const h = await harness();
    await h.join("host", "Ana");
    await h.connectSettled("spectator");
    await h.send("spectator", { type: "watch" });

    for (let index = 0; index < MAX_VISITORS - 1; index += 1) {
      await h.connectSettled(`visitor-${index}`);
    }

    const held = h.store.holdWrites();
    const stopped = h.send("spectator", { type: "stopWatching" });
    await held.started;

    try {
      expect(framesOf(h.connect("last-visitor"))).toMatchObject([
        { type: "preview" },
      ]);
    } finally {
      held.release();
    }

    await stopped;

    expect(closesOf(h.socket("spectator"))).toStrictEqual([
      ROOM_BUSY_CLOSE_CODE,
    ]);
    expect(closesOf(h.socket("visitor-0"))).toStrictEqual([]);
    expect(closesOf(h.socket("last-visitor"))).toStrictEqual([]);
  });

  it("keeps a rejoining connection a Visitor and sends a preview if an earlier save revokes its token", async () => {
    const h = await harness();
    await h.join("host", "Ana");
    const guest = await h.join("guest", "Ben");
    const held = h.store.holdWrites();
    const kicked = h.send("host", { playerId: guest.playerId, type: "kick" });
    await held.started;

    const returning = h.net.open("returning", h.now());

    const rejoin = h
      .room()
      .connect(returning.id, PROTOCOL_VERSION, guest.token);

    held.release();
    await kicked;
    await rejoin;

    expect(framesOf(returning)).toMatchObject([{ type: "preview" }]);
    expect(h.admission(returning.id)).toBeNull();
  });

  it("flushes departures if a rejoining socket drops while its Seat is being saved", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.closed("ana-tab");

    const held = h.store.holdWrites();
    const returning = h.net.open("ana-return", h.now());
    const rejoin = h.room().connect(returning.id, PROTOCOL_VERSION, ana.token);
    await held.started;

    try {
      returning.open = false;
    } finally {
      held.release();
    }

    await rejoin;

    expect(player(h, ana.playerId).connected).toBeFalsy();
  });

  it("turns a connection away only when every open connection is admitted", async () => {
    const h = await harness();
    const ana = await h.join("tab-0", "Ana");

    for (let index = 1; index < MAX_CONNECTIONS; index += 1) {
      await h.join(`tab-${index}`, "", ana.token);
    }

    expect(h.room().rejectConnect(PROTOCOL_VERSION)).toStrictEqual({
      code: ROOM_BUSY_CLOSE_CODE,
      reason: "Room busy",
    });
    expect(h.connect("extra").deliveries).toStrictEqual([
      { close: ROOM_BUSY_CLOSE_CODE, reason: "Room busy" },
    ]);

    await h.closed("tab-0");

    expect(h.room().rejectConnect(PROTOCOL_VERSION)).toBeNull();
    expect(framesOf(h.connect("next"))).toMatchObject([{ type: "preview" }]);
  });
});

describe("spectating a room", () => {
  it("only shares live state after admission and returns to the preview after Stop watching", async () => {
    const h = await harness();
    await h.join("host", "Ana");
    await h.send("host", { text: "Private table chat", type: "chat" });

    expect(framesOf(h.connect("guest"))).toStrictEqual([
      {
        room: {
          code: "ABCDE",
          locked: false,
          phase: "lobby",
          players: [
            {
              avatar: h.stored().game.players[0]?.avatar,
              id: "id-1",
              name: "Ana",
            },
          ],
          spectatorCount: 0,
        },
        type: "preview",
      },
    ]);

    const admitted = await h.send("guest", { type: "watch" });
    expect(admitted.guest?.slice(0, 2)).toMatchObject([
      { type: "watching" },
      {
        lists: { log: { after: null } },
        room: { spectatorCount: 1 },
        type: "state",
      },
    ]);
    expect([
      ...repliesTo(
        await h.send("guest", { text: "hi", type: "chat" }),
        "guest"
      ),
      ...repliesTo(await h.send("guest", { type: "start" }), "guest"),
    ]).toStrictEqual([
      { message: "Join the room first.", type: "error" },
      { message: "Join the room first.", type: "error" },
    ]);

    const stopped = await h.send("guest", { type: "stopWatching" });
    const synced = await h.send("guest", { type: "sync" });

    expect({
      guest: [...typesTo(stopped, "guest"), ...typesTo(synced, "guest")],
      spectators: stateTo(stopped, "host").room.spectatorCount,
    }).toStrictEqual({ guest: ["preview", "preview"], spectators: 0 });
  });

  it("allows watching a full roster and limits watchers independently", async () => {
    const h = await harness();

    for (let index = 0; index < MAX_PLAYERS; index += 1) {
      await h.join(`player-${index}`, `Player ${index}`);
    }

    for (let index = 0; index < MAX_SPECTATORS; index += 1) {
      const connection = `watcher-${index}`;
      h.connect(connection);
      expect(
        repliesTo(await h.send(connection, { type: "watch" }), connection)[0]
      ).toStrictEqual({ type: "watching" });
    }

    h.connect("extra");
    expect(
      repliesTo(await h.send("extra", { type: "watch" }), "extra")[0]
    ).toMatchObject({ type: "watchError" });
    expect(
      stateTo(await h.closed("watcher-0"), "player-0").room.spectatorCount
    ).toBe(MAX_SPECTATORS - 1);
    expect(
      stateTo(await h.send("extra", { type: "watch" }), "player-0").room
        .spectatorCount
    ).toBe(MAX_SPECTATORS);
    expect(h.stored().game.players).toHaveLength(MAX_PLAYERS);
  });

  it("keeps play paused with only Spectators connected and clears stale watchers", async () => {
    const { h } = await roundWhereHostMovesFirst();
    h.connect("guest");
    await h.send("guest", { type: "watch" });
    await h.closed("ana-tab");
    await h.closed("ben-tab");
    const { drawSeq, hostId, turnId } = h.stored().game;

    h.advance(IDLE_EXPIRY_MS);
    h.ping("guest");
    await h.alarm();
    expect(h.exists()).toBeTruthy();
    expect(h.stored().game).toMatchObject({ drawSeq, hostId, turnId });
    expect(h.stored()).toMatchObject({
      botTurn: null,
      hostLeftAt: null,
      stall: null,
    });

    h.connect("visitor");
    h.advance(1);
    h.ping("visitor");
    h.advance(HEARTBEAT_STALE_MS - 1);
    const stale = await h.alarm();
    expect(stale.guest).toStrictEqual([
      { close: 1001, reason: "Heartbeat timed out" },
    ]);
    expect(stale.visitor).toMatchObject([
      { room: { spectatorCount: 0 }, type: "preview" },
    ]);
  });

  it("keeps a player seated when the game starts before their switch to watching arrives", async () => {
    const h = await harness();
    const host = await h.join("host", "Ana");
    await h.join("ben-tab", "Ben");
    await h.edit(({ game }) => {
      startGame(game, host.playerId, random);
    });

    const refused = await h.send("ben-tab", { type: "watchInstead" });

    expect(refused).toMatchObject({ "ben-tab": [{ type: "watchError" }] });
    expect(h.stored().game.players.map(({ name }) => name)).toStrictEqual([
      "Ana",
      "Ben",
    ]);
    expect(h.admission("ben-tab")).toHaveProperty("playerId");
  });

  it("keeps a player seated when the spectator limit is reached", async () => {
    const h = await harness();
    await h.join("host", "Ana");
    await h.join("ben-tab", "Ben");

    for (let index = 0; index < MAX_SPECTATORS; index += 1) {
      h.connect(`watcher-${index}`);
      await h.send(`watcher-${index}`, { type: "watch" });
    }

    expect(
      repliesTo(await h.send("ben-tab", { type: "watchInstead" }), "ben-tab")
    ).toMatchObject([
      { message: "The spectator limit has been reached.", type: "watchError" },
    ]);
    expect(h.admission("ben-tab")).toHaveProperty("playerId");
  });
});

describe("delivering a step", () => {
  it("answers typing and sync without saving", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    h.connect("visitor");
    h.store.fail("save");

    const typing = await h.send("ana-tab", { active: true, type: "typing" });
    const sync = await h.send("visitor", { type: "sync" });
    const chatted = await h.send("ana-tab", { text: "hi", type: "chat" });

    expect([typing, sync]).toStrictEqual([
      {},
      { visitor: [expect.objectContaining({ type: "preview" })] },
    ]);
    expect(chatted).toStrictEqual({});
    expect(h.stored().game.log.at(-1)).not.toMatchObject({ text: "hi" });
  });

  it("broadcasts nothing from a room that expired and closes every connection", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.send("ana-tab", { type: "addBot" });
    h.connect("visitor");

    const left = await h.send("ana-tab", { type: "leave" });

    expect(left).toStrictEqual({
      "ana-tab": [{ close: ROOM_REMOVED_CLOSE_CODE, reason: "left" }],
      visitor: [{ close: ROOM_MISSING_CLOSE_CODE, reason: "Room closed" }],
    });
  });
});

describe("a Room without a saved record", () => {
  it("closes the connections it wakes up with, and any that arrive", async () => {
    const h = await harness({ create: false });
    h.net.open("survivor", h.now());

    await h.restart();
    const late = h.connect("late");

    expect(h.exists()).toBeFalsy();
    expect(closesOf(h.socket("survivor"))).toStrictEqual([
      ROOM_MISSING_CLOSE_CODE,
    ]);
    expect(closesOf(late)).toStrictEqual([ROOM_MISSING_CLOSE_CODE]);
  });
});

const lostJoin = async (
  h: Harness,
  id: string,
  name: string,
  token: string
) => {
  await h.connectSettled(id);
  h.store.onNextSave(() => {
    h.net.vanish(id);
  });

  const seen = await h.send(id, { name, token, type: "join" });

  return messagesIn(seen[id] ?? []);
};

describe("a first join the browser never heard back from", () => {
  it.each(["Someone else"])(
    "resumes the same Host when the browser retries with its token and the name %j",
    async (retryName) => {
      const h = await harness();
      const token = crypto.randomUUID();
      await expect(lostJoin(h, "tab", "Ana", token)).resolves.toStrictEqual([]);
      const [saved] = h.stored().game.players;

      expect({ hostId: h.stored().game.hostId, saved }).toMatchObject({
        hostId: saved?.id,
        saved: { connected: false, name: "Ana" },
      });

      const retried = await h.join("tab-2", retryName, token);

      expect({
        admission: h.admission("tab-2"),
        hostId: h.stored().game.hostId,
        playerId: retried.playerId,
        players: h.stored().game.players,
        tokens: h.stored().tokens,
      }).toMatchObject({
        admission: { playerId: saved?.id },
        hostId: saved?.id,
        playerId: saved?.id,
        players: [{ connected: true, id: saved?.id, name: "Ana" }],
        tokens: { [String(saved?.id)]: token },
      });
      expect(Object.keys(h.stored().tokens)).toHaveLength(1);
    }
  );
});

describe("a failed step", () => {
  it("does not admit a failed join or lose the next broadcast after a failed save", async () => {
    const h = await harness();
    await h.join("host", "Host");
    h.connect("visitor");

    const joinRequest = {
      name: "Visitor",
      token: crypto.randomUUID(),
      type: "join",
    } as const;

    h.store.fail("save");
    expect(
      typesTo(await h.send("visitor", joinRequest), "visitor")
    ).toStrictEqual([]);
    expect(h.admission("visitor")).toBeNull();
    expect(
      typesTo(await h.send("visitor", { type: "sync" }), "visitor")
    ).toStrictEqual(["preview"]);

    await h.send("host", { text: "First chat", type: "chat" });
    h.store.fail("save");
    await h.send("host", { text: "Lost draft", type: "chat" });
    await h.send("host", { text: "Saved chat", type: "chat" });

    expect(latestState(h, "host")).toMatchObject({
      lists: { log: { after: 2, entries: [{ text: "Saved chat" }], seq: 3 } },
      room: { players: [expect.objectContaining({ name: "Host" })] },
    });

    await h.send("visitor", joinRequest);
    expect({
      players: latestState(h, "visitor").room.players.length,
      reports: h.reports,
    }).toStrictEqual({
      players: 2,
      reports: ["room_message_failed", "room_message_failed"],
    });
  });

  it("rejects a move whose save fails so the browser can retry it", async () => {
    const h = await harness();
    await h.join("host", "Host");
    await h.join("guest", "Guest");
    h.store.fail("save");

    const failed = await h.send("host", {
      requestId: requestId(1),
      type: "start",
    });

    expect(failed).toStrictEqual({
      host: [
        {
          message: "That move couldn't be saved. Try again.",
          requestId: requestId(1),
          stale: false,
          type: "rejected",
        },
      ],
    });
    expect(h.stored().game.phase).toBe("lobby");

    const retried = await h.send("host", {
      requestId: requestId(2),
      type: "start",
    });

    expect(repliesTo(retried, "host")).toStrictEqual([
      { requestId: requestId(2), type: "accepted" },
    ]);
  });

  it("handles a message after a failed departure save and retries the departure", async () => {
    const h = await harness();
    await h.join("host", "Host");
    await h.join("guest", "Guest");
    h.store.fail("save");
    await expect(h.closed("host")).rejects.toThrow(h.store.storageFailure);

    h.store.fail("save");
    await h.send("guest", { text: "Still here", type: "chat" });

    expect(latestState(h, "guest").room.players[0]?.connected).toBeFalsy();
    expect(h.stored().game.log.at(-1)).toMatchObject({ text: "Still here" });
    expect(h.reports).toStrictEqual(["departures_flush_failed"]);
  });

  it("keeps a player online after a failed send when another Seat survives", async () => {
    const h = await harness();
    const host = await h.join("host", "Host");
    await h.join("sibling", "", host.token);
    await h.join("guest", "Guest");
    h.socket("host").failSend = true;

    await h.send("guest", { text: "Hello", type: "chat" });

    expect(closesOf(h.socket("host"))).toStrictEqual([1011]);
    expect(h.reports).toStrictEqual(["send_failed"]);
    expect(latestState(h, "sibling").lists.log.entries).toMatchObject([
      { text: "Hello" },
    ]);
    expect(player(h, host.playerId).connected).toBeTruthy();
    expect(h.stored().hostLeftAt).toBeNull();
  });

  it("drops a connection whose admission can't be written and takes the player offline", async () => {
    const h = await harness();
    await h.join("host", "Host");
    h.connect("visitor");
    h.socket("visitor").failAttach = true;

    await h.send("visitor", {
      name: "Visitor",
      token: crypto.randomUUID(),
      type: "join",
    });

    expect(closesOf(h.socket("visitor"))).toStrictEqual([1011]);
    expect(latestState(h, "host").room.players).toMatchObject([
      { connected: true, name: "Host" },
      { connected: false, name: "Visitor" },
    ]);
    expect(h.reports).toStrictEqual(["admission_failed"]);
  });
});
