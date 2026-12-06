/* oxlint-disable eslint/no-await-in-loop -- Messages reach the Room one at a time, in order. */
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
  chat,
  DEAL_HISTORY_LIMIT,
  MAX_PLAYERS,
  nextRound,
  startGame,
} from "./engine";
import { CHAT_MAX_LENGTH, isChat } from "./game-log";
import type { LogEntry } from "./game-log";
import { MAX_SPECTATORS, STALE_MOVE } from "./moves";
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_STALE_MS,
  NO_LISTS,
  PROTOCOL_VERSION,
  RECEIPT_LIMIT,
  receiveState,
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

const logTexts = (message: StateMessage) =>
  message.lists.log.entries.map((entry) =>
    isChat(entry) ? entry.text : entry.event.type
  );

const dealSeqs = (message: StateMessage) =>
  message.lists.dealHistory.entries.map((event) => event.seq);

const player = (h: Harness, id: string) => {
  const found = h
    .stored()
    .game.players.find((candidate) => candidate.id === id);

  if (!found) {
    throw new Error(`No player ${id}`);
  }

  return found;
};

const chatAs = async (h: Harness, id: string, text: string) => {
  h.advance(REQUEST_LIMIT_WINDOW_MS);

  return await h.send(id, { text, type: "chat" });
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
  it("shows a new connection the join preview", async () => {
    const h = await harness();

    expect(framesOf(h.connect("tab"))).toMatchObject([{ type: "preview" }]);
  });

  it("seats a new player and welcomes them before broadcasting the table", async () => {
    const h = await harness();
    h.connect("tab");

    const token = crypto.randomUUID();
    const seen = await h.send("tab", { name: "  Ana  ", token, type: "join" });

    expect(typesTo(seen, "tab")).toStrictEqual(["welcome", "state", "state"]);
    expect(welcomeIn(seen.tab ?? [])).toStrictEqual({
      playerId: "id-1",
      receipts: [],
      type: "welcome",
    });
    expect({
      names: h.stored().game.players.map((p) => p.name),
      tokens: h.stored().tokens,
    }).toStrictEqual({ names: ["Ana"], tokens: { "id-1": token } });
    expect(h.admission("tab")).toStrictEqual({
      playerId: "id-1",
      seatedAt: START,
      typing: null,
    });
    expect(h.store.alarm()).toBe(START + HEARTBEAT_STALE_MS);
  });

  it("rejects a blank name", async () => {
    const h = await harness();
    h.connect("tab");

    const seen = await h.send("tab", {
      name: "   ",
      token: crypto.randomUUID(),
      type: "join",
    });

    expect(seen.tab).toStrictEqual([
      { message: "Enter a name to join.", type: "error" },
    ]);
  });

  it("rejects a name made only of invisible characters", async () => {
    const h = await harness();
    h.connect("tab");

    const seen = await h.send("tab", {
      name: "\u200B\u2060\uFEFF",
      token: crypto.randomUUID(),
      type: "join",
    });

    expect(seen.tab).toStrictEqual([
      { message: "Enter a name to join.", type: "error" },
    ]);
  });

  it("seats a name without the invisible characters hidden in it", async () => {
    const h = await harness();
    await h.join("tab", "A\u200Bna");

    expect(h.stored().game.players.map((p) => p.name)).toStrictEqual(["Ana"]);
  });

  it("seats a player with the avatar they picked", async () => {
    const h = await harness();
    const { playerId } = await h.join("tab", "Ana", undefined, 7);

    expect(player(h, playerId).avatar).toBe(7);
  });

  it("assigns an avatar nobody has when the pick is missing or unknown", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben", undefined, 99);

    expect(player(h, ana.playerId).avatar).toBe(13);
    expect(player(h, ben.playerId).avatar).toBe(14);
  });

  it("keeps the first avatar when a player rejoins by token", async () => {
    const h = await harness();
    const ana = await h.join("tab-1", "Ana", undefined, 3);

    await h.join("tab-2", "", ana.token, 15);

    expect(player(h, ana.playerId).avatar).toBe(3);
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

  it.each([
    { label: "a missing", token: null },
    { label: "a malformed", token: "not-a-uuid" },
    { label: "an over-long", token: `${crypto.randomUUID()}x` },
  ])(
    "rejects a join with $label token without adding a player",
    async ({ token }) => {
      const h = await harness();
      h.connect("tab");

      const seen = await h.traffic(async () => {
        await h
          .room()
          .receive("tab", JSON.stringify({ name: "Ana", token, type: "join" }));
      });

      expect(seen.tab).toStrictEqual([
        { message: "That message wasn't understood.", type: "error" },
      ]);
      expect(h.stored().game.players).toStrictEqual([]);
      expect(h.stored().tokens).toStrictEqual({});
    }
  );

  it("rejoins by token from a second tab and after going offline", async () => {
    const h = await harness();
    const ana = await h.join("tab-1", "Ana");
    await h.join("ben-tab", "Ben");

    const second = await h.join("tab-2", "", ana.token);
    expect(second.playerId).toBe(ana.playerId);

    await h.closed("tab-1");
    await h.closed("tab-2");
    expect(player(h, ana.playerId).connected).toBeFalsy();

    await h.join("tab-3", "", ana.token);
    expect(player(h, ana.playerId).connected).toBeTruthy();
    expect(h.stored().game.players).toHaveLength(2);
  });
});

describe("commands", () => {
  it("accepts a move after broadcasting it, and the welcome on reconnect remembers it", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");

    const seen = await h.send("ana-tab", {
      requestId: requestId(1),
      type: "start",
    });

    expect(seen["ana-tab"]).toMatchObject([
      { type: "state" },
      { requestId: requestId(1), type: "accepted" },
    ]);
    expect(h.stored().game.phase).toBe("playing");

    await h.closed("ana-tab");
    await expect(h.join("ana-tab-2", "", ana.token)).resolves.toMatchObject({
      receipts: [requestId(1)],
    });
    expect(Object.hasOwn(h.stored().receipts, ben.playerId)).toBeFalsy();
  });

  it("rejects a move from a tab that hasn't joined, quoting the request", async () => {
    const h = await harness();
    h.connect("tab");

    const seen = await h.send("tab", {
      requestId: requestId(1),
      type: "start",
    });

    expect(seen.tab).toStrictEqual([
      {
        message: "Join the room first.",
        requestId: requestId(1),
        stale: false,
        type: "rejected",
      },
    ]);
  });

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

  it("only lets seated players chat", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    h.connect("lurker");

    const seated = await h.send("ana-tab", { text: "hi", type: "chat" });
    let saved = false;
    h.store.onNextSave(() => {
      saved = true;
    });
    const lurking = await h.send("lurker", { text: "hi", type: "chat" });

    expect(saved).toBeFalsy();
    expect(typesTo(seated, "lurker")).toStrictEqual(["preview"]);
    expect(lurking).toStrictEqual({
      lurker: [{ message: "Join the room first.", type: "error" }],
    });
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

  it("relays a seated player's typing to everyone but their own Seats, without changing the room", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    await h.join("ana-phone", "", ana.token);
    h.connect("lurker");
    const before = h.stored();

    const typing = await h.send("ana-tab", { active: true, type: "typing" });
    const lurking = await h.send("lurker", { active: true, type: "typing" });

    expect([typing, lurking]).toStrictEqual([
      {
        "ben-tab": [{ active: true, playerId: ana.playerId, type: "typing" }],
      },
      {},
    ]);
    expect(h.stored()).toStrictEqual(before);
  });

  it("relays one typing stop after each start, and none before", async () => {
    const { relayed } = await typingRelays();

    await expect(relayed(false, true, false, false)).resolves.toStrictEqual([
      true,
      false,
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

const lastActiveOnTwoSeats = async () => {
  const { ana, ben, h } = await roundWhereHostMovesFirst();
  await h.edit(({ game }) => {
    game.deck = [num(903, 7), num(904, 8), num(905, 9)];
  });
  await h.send("ana-tab", { type: "hit" });
  await h.send("ben-tab", { type: "stay" });
  await h.join("ana-phone", "", ana.token);
  expect(h.stored().game.turnId).toBe(ana.playerId);

  return { ana, ben, h };
};

describe("the Move sequence", () => {
  it("lets only the first of two Seats' Hits land on the same Move", async () => {
    const { ana, h } = await lastActiveOnTwoSeats();
    const { moveSeq } = h.stored().game;

    await h.send("ana-tab", { moveSeq, requestId: requestId(1), type: "hit" });

    const second = await h.send("ana-phone", {
      moveSeq,
      requestId: requestId(2),
      type: "hit",
    });

    expect(player(h, ana.playerId).hand).toHaveLength(3);
    expect(h.stored().game.turnId).toBe(ana.playerId);
    expect(repliesTo(second, "ana-phone")).toStrictEqual([
      {
        message: STALE_MOVE,
        requestId: requestId(2),
        stale: true,
        type: "rejected",
      },
    ]);
    expect(h.stored().receipts[ana.playerId]).toStrictEqual([requestId(1)]);
  });

  it("refuses the host's move for an offline player once the automatic move made it", async () => {
    const { ana, ben, h } = await roundWhereHostMovesFirst();
    await h.edit(({ game }) => {
      game.deck = [num(903, 7), num(904, 8)];
      game.players.find(({ id }) => id === ben.playerId)?.hand.splice(0);
    });
    await h.send("ana-tab", { type: "stay" });
    await h.closed("ben-tab");
    const shown = latestState(h, "ana-tab").room.moveSeq;

    h.advance(ABSENT_GRACE_MS);
    h.ping("ana-tab");
    await h.alarm();
    expect(player(h, ben.playerId).hand).toHaveLength(1);
    expect(h.stored().game.turnId).toBe(ben.playerId);

    const late = await h.send("ana-tab", {
      forId: ben.playerId,
      moveSeq: shown,
      requestId: requestId(1),
      type: "hit",
    });

    expect(player(h, ben.playerId).hand).toHaveLength(1);
    expect(repliesTo(late, "ana-tab")).toMatchObject([
      { requestId: requestId(1), stale: true, type: "rejected" },
    ]);
    expect(player(h, ana.playerId).status).toBe("stayed");
  });

  it("keeps a move valid through chat, reactions, settings and presence", async () => {
    const { ana, ben, h } = await roundWhereHostMovesFirst();
    const shown = h.stored().game.moveSeq;

    await h.send("ben-tab", { text: "hurry up", type: "chat" });
    await h.send("ben-tab", {
      emoji: "😬",
      messageId: h.stored().game.logSeq,
      type: "react",
    });
    await h.send("ana-tab", { botSpeed: "fast", type: "configure" });
    await h.join("ben-phone", "", ben.token);
    await h.closed("ben-phone");
    await h.edit(({ game }) => {
      game.deck = [num(903, 7)];
    });

    const seen = await h.send("ana-tab", {
      moveSeq: shown,
      requestId: requestId(1),
      type: "hit",
    });

    expect(repliesTo(seen, "ana-tab")).toStrictEqual([
      { requestId: requestId(1), type: "accepted" },
    ]);
    expect(player(h, ana.playerId).hand).toHaveLength(2);
  });

  it("keeps a Seat's receipt when another Seat of the same player moves after it", async () => {
    const { ana, h } = await roundWhereHostMovesFirst();
    await h.join("ana-phone", "", ana.token);
    await h.edit(({ game }) => {
      game.deck = [num(903, 7), num(904, 8)];
    });
    h.socket("ana-tab").failSend = true;

    await h.send("ana-tab", { requestId: requestId(1), type: "hit" });
    await h.closed("ana-tab");
    await h.send("ben-tab", { type: "stay" });
    await h.send("ana-phone", { requestId: requestId(2), type: "hit" });

    await expect(h.join("ana-tab-2", "", ana.token)).resolves.toMatchObject({
      receipts: [requestId(1), requestId(2)],
    });
  });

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

  it(`remembers only each player's last ${RECEIPT_LIMIT} moves`, async () => {
    const { ana, h } = await roundWhereHostMovesFirst();

    const older = Array.from({ length: RECEIPT_LIMIT }, (_, index) =>
      requestId(100 + index)
    );

    await h.edit((saved) => {
      saved.game.deck = [num(903, 7)];
      saved.receipts[ana.playerId] = older;
    });

    await h.send("ana-tab", { requestId: requestId(1), type: "hit" });

    expect(h.stored().receipts[ana.playerId]).toStrictEqual([
      ...older.slice(1),
      requestId(1),
    ]);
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

  it("only lets the host kick", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");

    const seen = await h.send("ben-tab", {
      playerId: ana.playerId,
      requestId: requestId(1),
      type: "kick",
    });

    expect(seen).toStrictEqual({
      "ben-tab": [
        {
          message: "Only the host can remove players.",
          requestId: requestId(1),
          stale: false,
          type: "rejected",
        },
      ],
    });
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
      evict: async (h: Harness, benId: string) =>
        await h.send("ana-tab", { playerId: benId, type: "kick" }),
      how: "kick",
      watching: null,
    },
    {
      evict: async (h: Harness) => await h.send("ben-tab", { type: "leave" }),
      how: "leave",
      watching: null,
    },
    {
      evict: async (h: Harness) =>
        await h.send("ben-tab", { type: "watchInstead" }),
      how: "watch instead",
      watching: "ben-tab",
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

      await evict(h, ben.playerId);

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
  it("keeps a player online while another of their tabs is open", async () => {
    const h = await harness();
    const ana = await h.join("tab-1", "Ana");
    await h.join("tab-2", "", ana.token);
    await h.join("ben-tab", "Ben");

    await expect(h.closed("tab-1")).resolves.toStrictEqual({});
    expect(player(h, ana.playerId).connected).toBeTruthy();

    const last = await h.closed("tab-2");
    expect(stateTo(last, "ben-tab").room.players[0]?.connected).toBeFalsy();
    expect(player(h, ana.playerId).connected).toBeFalsy();
  });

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

  it("takes a player offline when their Seat errors", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");

    const seen = await h.traffic(async () => {
      await h.room().errored("ana-tab");
    });

    expect(seen["ana-tab"]).toStrictEqual([
      { close: 1011, reason: "Connection failed" },
    ]);
    expect(player(h, ana.playerId).connected).toBeFalsy();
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

  it("settles each batch of departures before the next, including Seats a broadcast drops", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");
    const cara = await h.join("cara-tab", "Cara");
    h.socket("cara-tab").failSend = true;

    const seen = await h.closed("ben-tab");

    const presence = statesIn(seen["ana-tab"] ?? []).map(({ room }) =>
      room.players.map(({ connected }) => connected)
    );

    expect(presence).toStrictEqual([
      [true, false, true],
      [true, false, false],
    ]);
    expect(closesOf(h.socket("cara-tab"))).toStrictEqual([1011]);
    expect(
      [ana, ben, cara].map(({ playerId }) => player(h, playerId).connected)
    ).toStrictEqual([true, false, false]);
  });
});

describe("clocks", () => {
  it("hands the host on after the host grace period", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");
    await h.closed("ana-tab");
    h.advance(HOST_GRACE_MS);
    h.ping("ben-tab");

    expect(typesTo(await h.alarm(), "ben-tab")).toStrictEqual(["state"]);
    expect(h.stored().game.hostId).toBe(ben.playerId);
    expect(h.stored().game.hostId).not.toBe(ana.playerId);
  });

  it("plays for an offline player after a stall", async () => {
    const { ana, h } = await roundWhereHostMovesFirst();
    await h.closed("ana-tab");
    expect(h.stored().stall).toStrictEqual({
      playerId: ana.playerId,
      since: START,
    });

    h.advance(ABSENT_GRACE_MS);
    h.ping("ben-tab");
    await h.alarm();

    expect(h.stored().game.turnId).not.toBe(ana.playerId);
  });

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

  it("expires an idle room with only unadmitted or silent connections", async () => {
    const open = await harness();
    open.connect("lurker");
    open.advance(IDLE_EXPIRY_MS);
    await open.alarm();
    expect(open.exists()).toBeFalsy();

    const silent = await harness();
    await silent.join("tab", "Ana");
    silent.advance(IDLE_EXPIRY_MS);
    await silent.alarm();
    expect(silent.exists()).toBeFalsy();

    const empty = await harness();
    empty.advance(IDLE_EXPIRY_MS);
    await empty.alarm();
    expect(empty.exists()).toBeFalsy();
  });
});

describe("bots", () => {
  it("lets the host add a bot that is always present", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");

    const seen = await h.send("ana-tab", {
      requestId: requestId(1),
      type: "addBot",
    });

    const [, bot] = h.stored().game.players;

    expect(typesTo(seen, "ana-tab")).toStrictEqual(["state", "accepted"]);
    expect(bot).toMatchObject({ bot: true, connected: true });
    await expect(h.restart()).resolves.toStrictEqual({});
    expect(Object.keys(h.stored().tokens)).toHaveLength(1);
  });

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

  it("deletes the room when the last person leaves a table of bots", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.send("ana-tab", { type: "addBot" });

    await h.send("ana-tab", { type: "leave" });

    expect(h.exists()).toBeFalsy();
    expect(h.store.record()).toBeNull();
  });

  it("keeps the room while another person is still seated", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    await h.send("ana-tab", { type: "addBot" });

    await h.send("ana-tab", { type: "leave" });

    expect(h.exists()).toBeTruthy();
    expect(player(h, h.stored().game.hostId ?? "").name).toBe("Ben");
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

  it("rejects a guest changing settings", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");

    const seen = await h.send("ben-tab", {
      requestId: requestId(1),
      targetScore: 300,
      type: "configure",
    });

    expect(seen).toStrictEqual({
      "ben-tab": [
        {
          message: "Only the host can do that.",
          requestId: requestId(1),
          stale: false,
          type: "rejected",
        },
      ],
    });
    expect(h.stored().game.settings.targetScore).toBe(200);
  });

  it("turns new players away from a locked room but lets seated players rejoin", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");
    await h.send("ana-tab", { locked: true, type: "configure" });

    h.connect("cara-tab");
    await expect(
      h.send("cara-tab", {
        name: "Cara",
        token: crypto.randomUUID(),
        type: "join",
      })
    ).resolves.toStrictEqual({
      "cara-tab": [
        {
          message: "This room is locked. Ask the host to unlock it.",
          type: "error",
        },
      ],
    });

    await h.closed("ben-tab");
    await expect(h.join("ben-phone", "", ben.token)).resolves.toMatchObject({
      playerId: ben.playerId,
    });

    await h.send("ana-tab", { locked: false, type: "configure" });
    await expect(h.join("cara-tab", "Cara")).resolves.toMatchObject({
      type: "welcome",
    });
  });

  it("lets the host lock the room and speed up bots mid-game, but not change the winning score", async () => {
    const { h } = await roundWhereHostMovesFirst();

    await h.send("ana-tab", {
      botSpeed: "fast",
      locked: true,
      type: "configure",
    });
    expect(h.stored().game.settings).toMatchObject({
      botSpeed: "fast",
      locked: true,
    });

    const seen = await h.send("ana-tab", {
      requestId: requestId(2),
      targetScore: 100,
      type: "configure",
    });

    expect(seen["ana-tab"]).toStrictEqual([
      {
        message: "You can only change the winning score in the lobby.",
        requestId: requestId(2),
        stale: false,
        type: "rejected",
      },
    ]);
    expect(h.stored().game.settings.targetScore).toBe(200);

    h.connect("cara-tab");
    expect(
      repliesTo(
        await h.send("cara-tab", {
          name: "Cara",
          token: crypto.randomUUID(),
          type: "join",
        }),
        "cara-tab"
      )
    ).toStrictEqual([
      {
        message: "This room is locked. Ask the host to unlock it.",
        type: "error",
      },
    ]);
  });
});

describe("sending the log", () => {
  it("rejects reactions from Spectators and on game-log entries", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    const joinedId = h.stored().game.logSeq;
    await h.send("ana-tab", { text: "hello", type: "chat" });
    h.connect("spectator-tab");
    await h.send("spectator-tab", { type: "watch" });

    const react = async (connection: string, messageId: number) =>
      repliesTo(
        await h.send(connection, {
          emoji: "👍",
          messageId,
          requestId: requestId(messageId),
          type: "react",
        }),
        connection
      );

    let saved = false;
    h.store.onNextSave(() => {
      saved = true;
    });
    await expect(
      react("spectator-tab", h.stored().game.logSeq)
    ).resolves.toMatchObject([
      { message: "Join the room first.", type: "rejected" },
    ]);
    expect(saved).toBeFalsy();
    await expect(react("ana-tab", joinedId)).resolves.toMatchObject([
      { type: "rejected" },
    ]);
    expect(h.stored().game.chatReactions.size).toBe(0);
  });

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

  it("sends the whole log to a player who joins, and to one who rejoins", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.send("ana-tab", { text: "hello", type: "chat" });

    h.connect("ben-tab");

    const joined = await h.send("ben-tab", {
      name: "Ben",
      token: crypto.randomUUID(),
      type: "join",
    });

    expect(statesIn(joined["ben-tab"] ?? [])[0]?.lists.log).toStrictEqual({
      after: null,
      entries: h.stored().game.log,
      first: 1,
      seq: h.stored().game.logSeq,
    });

    await h.closed("ana-tab");
    h.connect("ana-tab-2");

    const rejoined = await h.send("ana-tab-2", {
      name: "",
      token: ana.token,
      type: "join",
    });

    const [opened] = statesIn(rejoined["ana-tab-2"] ?? []);

    expect(opened?.lists.log.after).toBeNull();
    expect(opened && logTexts(opened)).toStrictEqual([
      "joined",
      "hello",
      "joined",
    ]);
  });

  it("applies trimmed log deltas and rejoins with the retained log and last move", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    await h.send("ana-tab", { requestId: requestId(1), type: "start" });

    let current = receiveState(
      NO_LISTS,
      stateTo(await h.send("ana-tab", { type: "sync" }), "ana-tab")
    );

    const initialFirst = current.room.log[0]?.id ?? 0;
    const text = `界${"\u0301".repeat(31)}`.repeat(CHAT_MAX_LENGTH);

    for (let count = 0; count < 25; count += 1) {
      const delta = stateTo(await chatAs(h, "ben-tab", text), "ana-tab");
      expect(delta.lists.log.after).toBe(current.lists.log?.seq);
      current = receiveState(current.lists, delta);
      expect(current.gaps).toStrictEqual([]);
    }

    expect(current.room.log).toStrictEqual(h.stored().game.log);
    expect(current.room.log[0]?.id).toBeGreaterThan(initialFirst);
    await h.closed("ana-tab");
    h.connect("new-tab");

    const rejoined = await h.send("new-tab", {
      name: "",
      token: ana.token,
      type: "join",
    });

    expect(welcomeIn(rejoined["new-tab"] ?? [])).toMatchObject({
      receipts: [requestId(1)],
      playerId: ana.playerId,
    });
    expect(statesIn(rejoined["new-tab"] ?? [])[0]?.lists.log).toStrictEqual({
      after: null,
      entries: current.room.log,
      first: current.room.log[0]?.id,
      seq: h.stored().game.logSeq,
    });
  });

  it("broadcasts only the entries added since the last broadcast", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    const seqAfterJoin = h.stored().game.logSeq;

    const sent = stateTo(
      await h.send("ana-tab", { text: "hi", type: "chat" }),
      "ana-tab"
    );

    expect(sent.lists.log).toStrictEqual({
      after: seqAfterJoin,
      entries: [expect.objectContaining({ text: "hi" })],
      first: 1,
      seq: seqAfterJoin + 1,
    });
    expect(sent.room).not.toHaveProperty("log");
    expect(sent.room.players.map((p) => p.name)).toStrictEqual(["Ana"]);
  });

  it("sends nothing new when the log hasn't changed", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    h.connect("ben-phone");

    const sent = stateTo(await h.closed("ben-tab"), "ana-tab");

    expect(sent.lists.log).toMatchObject({
      after: h.stored().game.logSeq,
      entries: [],
    });
  });

  it("includes entries logged without a broadcast in the next one", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    const before = h.stored().game.logSeq;
    await h.edit(({ game }) => {
      chat(game, ana.playerId, "quiet");
    });

    expect(
      logTexts(
        stateTo(
          await h.send("ana-tab", { text: "loud", type: "chat" }),
          "ana-tab"
        )
      )
    ).toStrictEqual(["quiet", "loud"]);
    expect(
      stateTo(
        await h.send("ana-tab", { text: "again", type: "chat" }),
        "ana-tab"
      ).lists.log.after
    ).toBe(before + 2);
  });

  it("replaces the log when a game starts, then carries on from it", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    await h.send("ben-tab", { text: "lobby chat", type: "chat" });

    const started = stateTo(
      await h.send("ana-tab", { type: "start" }),
      "ben-tab"
    );

    expect(started.lists.log.after).toBeNull();
    expect(logTexts(started)).not.toContain("lobby chat");
    expect(started.lists.log.entries).toStrictEqual(h.stored().game.log);

    const next = stateTo(
      await h.send("ben-tab", { text: "good luck", type: "chat" }),
      "ben-tab"
    );

    expect(next.lists.log.after).toBe(started.lists.log.seq);
    expect(logTexts(next)).toStrictEqual(["good luck"]);
  });

  it("replaces the log on play again", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    await h.send("ana-tab", { type: "start" });
    await h.edit(({ game }) => {
      game.phase = "gameOver";
    });
    await h.send("ben-tab", { text: "gg", type: "chat" });

    const again = stateTo(
      await h.send("ana-tab", { type: "start" }),
      "ben-tab"
    );

    expect(again.lists.log.after).toBeNull();
    expect(logTexts(again)).not.toContain("gg");
  });

  it("builds a full recovery snapshot without changing the stored room", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    await h.send("ana-tab", { text: "one", type: "chat" });
    const before = h.stored();
    h.advance(1000);

    const seen = await h.send("ana-tab", { type: "sync" });
    const snapshot = stateTo(seen, "ana-tab");

    expect(typesTo(seen, "ana-tab")).toStrictEqual(["state"]);
    expect(snapshot.lists.log.after).toBeNull();
    expect(logTexts(snapshot)).toStrictEqual(["joined", "one"]);
    expect(h.stored()).toStrictEqual(before);
  });

  it("remembers what it broadcast across hibernation", async () => {
    const h = await harness();
    const ana = await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");
    const broadcastSeq = h.stored().game.logSeq;
    h.net.vanish("ben-tab");

    const woken = await h.edit(({ game }) => {
      chat(game, ana.playerId, "after waking");
    });

    expect(stateTo(woken, "ana-tab").lists.log).toMatchObject({
      after: broadcastSeq,
      entries: [expect.objectContaining({ text: "after waking" })],
    });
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
  it("sends every kept draw to a tab that starts watching, and to one that rejoins", async () => {
    const { ana, h } = await roundWhereHostMovesFirst();

    h.connect("cat-tab");
    const watching = await h.send("cat-tab", { type: "watch" });
    const { game } = h.stored();

    expect(
      statesIn(watching["cat-tab"] ?? [])[0]?.lists.dealHistory
    ).toStrictEqual({
      after: null,
      entries: game.dealHistory,
      first: game.dealHistory[0]?.seq,
      seq: game.dealSeq,
    });

    await h.closed("ana-tab");
    h.connect("ana-tab-2");

    const rejoined = await h.send("ana-tab-2", {
      name: "",
      token: ana.token,
      type: "join",
    });

    const [opened] = statesIn(rejoined["ana-tab-2"] ?? []);

    expect(opened?.lists.dealHistory.after).toBeNull();
    expect(opened?.lists.dealHistory.entries).toStrictEqual(game.dealHistory);
    expect(opened?.room.drawSeq).toBe(game.drawSeq);
  });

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

  it("sends no draws when nothing was drawn", async () => {
    const { h } = await roundWhereHostMovesFirst();
    await h.send("ana-tab", { text: "one", type: "chat" });

    const sent = stateTo(
      await h.send("ana-tab", { text: "two", type: "chat" }),
      "ben-tab"
    );

    const { game } = h.stored();

    expect(sent.lists.dealHistory).toStrictEqual({
      after: game.dealSeq,
      entries: [],
      first: game.dealHistory[0]?.seq,
      seq: game.dealSeq,
    });
  });

  it("carries draws on across a new round and a new game", async () => {
    const { h } = await roundWhereHostMovesFirst();
    await h.send("ana-tab", { text: "ready", type: "chat" });
    const endOfRound = h.stored().game.dealSeq;
    await h.edit(({ game }) => {
      game.phase = "roundOver";
      game.deck = [num(904, 6), num(905, 9)];
    });

    const round = stateTo(
      await h.send("ana-tab", { requestId: requestId(1), type: "nextRound" }),
      "ben-tab"
    );

    expect(round.lists.dealHistory.after).toBe(endOfRound);
    expect(dealSeqs(round)[0]).toBe(endOfRound + 1);
    expect(dealSeqs(round).at(-1)).toBe(h.stored().game.dealSeq);

    const endOfGame = h.stored().game.dealSeq;
    await h.edit(({ game }) => {
      game.phase = "gameOver";
    });

    const again = stateTo(
      await h.send("ana-tab", { type: "start" }),
      "ben-tab"
    );

    expect(again.lists.dealHistory.after).toBe(endOfGame);
    expect(dealSeqs(again)[0]).toBe(endOfGame + 1);
  });

  it("includes draws made without a broadcast in the next one", async () => {
    const { h } = await roundWhereHostMovesFirst();

    const before = stateTo(
      await h.send("ana-tab", { text: "one", type: "chat" }),
      "ben-tab"
    ).lists.dealHistory.seq;

    await drawQuietly(h, 3);

    const sent = stateTo(
      await h.send("ana-tab", { text: "two", type: "chat" }),
      "ben-tab"
    );

    expect(sent.lists.dealHistory.after).toBe(before);
    expect(dealSeqs(sent)).toStrictEqual([before + 1, before + 2, before + 3]);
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

  it("sends every kept draw when the last broadcast is ahead of the room", async () => {
    const { h } = await roundWhereHostMovesFirst();
    const { dealSeq } = h.stored().game;
    await h.edit((saved) => {
      saved.broadcastSeqs = {
        dealHistory: dealSeq + 5,
        log: saved.game.logSeq,
      };
    });

    const sent = stateTo(
      await h.send("ana-tab", { text: "after a restore", type: "chat" }),
      "ben-tab"
    );

    const { game } = h.stored();

    expect(sent.lists.dealHistory).toStrictEqual({
      after: null,
      entries: game.dealHistory,
      first: game.dealHistory[0]?.seq,
      seq: dealSeq,
    });
  });

  it("builds a full recovery snapshot of draws without changing the stored room", async () => {
    const { h } = await roundWhereHostMovesFirst();
    await h.send("ana-tab", { text: "one", type: "chat" });
    const before = h.stored();

    const snapshot = stateTo(
      await h.send("ana-tab", { type: "sync" }),
      "ana-tab"
    );

    expect(snapshot.lists.dealHistory.after).toBeNull();
    expect(snapshot.lists.dealHistory.entries).toStrictEqual(
      before.game.dealHistory
    );
    expect(h.stored()).toStrictEqual(before);
  });

  it("remembers which draws it broadcast across hibernation", async () => {
    const { h } = await roundWhereHostMovesFirst();
    await h.send("ana-tab", { text: "one", type: "chat" });
    const before = h.stored().game.dealSeq;
    h.net.vanish("ben-tab");

    const woken = await h.edit(({ game }) => {
      game.drawSeq += 1;
      game.dealSeq = before + 1;
      game.dealHistory = [...game.dealHistory, drawn(before + 1, 7001)];
    });

    expect(stateTo(woken, "ana-tab").lists.dealHistory).toStrictEqual({
      after: before,
      entries: [drawn(before + 1, 7001)],
      first: h.stored().game.dealHistory[0]?.seq,
      seq: before + 1,
    });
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

  it("pauses a scheduled bot move when its only human player disconnects", async () => {
    const h = await harness();
    const host = await h.join("host", "Ana");
    await h.send("host", { type: "addBot" });
    h.connect("guest");
    await h.send("guest", { type: "watch" });

    await h.edit(({ game }) => {
      startGame(game, host.playerId, random);
      game.phase = "roundOver";
      game.round = 0;
      game.dealerIndex = 1;
      game.deck = [num(901, 5), num(902, 3)].toReversed();
    });
    await h.send("host", { type: "nextRound" });
    expect(h.stored().botTurn).not.toBeNull();

    const { drawSeq, turnId } = h.stored().game;
    await h.closed("host");
    h.advance(HOST_GRACE_MS);
    h.ping("guest");
    await h.alarm();

    expect(h.stored().botTurn).toBeNull();
    expect(h.stored().game).toMatchObject({ drawSeq, turnId });
  });

  it("lets a seated player give up their Seat and keep watching on the same connection", async () => {
    const h = await harness();
    await h.join("host", "Ana");
    const ben = await h.join("ben-tab", "Ben");
    await h.join("ben-other-tab", "", ben.token);

    const switched = await h.send("ben-tab", { type: "watchInstead" });

    expect(switched["ben-tab"]?.slice(0, 2)).toMatchObject([
      { type: "watching" },
      { room: { spectatorCount: 1 }, type: "state" },
    ]);
    expect(switched["ben-other-tab"]?.at(-1)).toStrictEqual({
      close: ROOM_REMOVED_CLOSE_CODE,
      reason: "left",
    });
    expect({
      admission: h.admission("ben-tab"),
      names: h.stored().game.players.map(({ name }) => name),
      token: Object.hasOwn(h.stored().tokens, ben.playerId),
    }).toStrictEqual({
      admission: { watchedAt: START },
      names: ["Ana"],
      token: false,
    });
    expect(
      logEvents(stateTo(switched, "host").lists.log.entries)
    ).toContainEqual(
      expect.objectContaining({ how: "leftToWatch", type: "evicted" })
    );
  });

  it("keeps the last human seated when watching would leave only bots", async () => {
    const h = await harness();
    await h.join("host", "Ana");
    await h.send("host", { type: "addBot" });

    const refused = await h.send("host", { type: "watchInstead" });

    expect(h.exists()).toBeTruthy();
    expect(repliesTo(refused, "host")).toMatchObject([{ type: "watchError" }]);
    expect(h.stored().game.players).toHaveLength(2);
    expect(h.admission("host")).toHaveProperty("playerId");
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

  it("deletes a table of bots when the last human player leaves while someone watches", async () => {
    const h = await harness();
    await h.join("host", "Ana");
    await h.send("host", { type: "addBot" });
    h.connect("guest");
    await h.send("guest", { type: "watch" });

    const left = await h.send("host", { type: "leave" });

    expect(h.exists()).toBeFalsy();
    expect(left.guest).toStrictEqual([
      { close: ROOM_MISSING_CLOSE_CODE, reason: "Room closed" },
    ]);
  });
});

describe("delivering a step", () => {
  it("sends the live table only to admitted connections and the join preview to visitors", async () => {
    const h = await harness();
    await h.join("ana-tab", "Ana");
    h.connect("visitor");
    h.connect("watcher");
    await h.send("watcher", { type: "watch" });

    const seen = await h.send("ana-tab", { text: "hi", type: "chat" });

    expect({
      ana: typesTo(seen, "ana-tab"),
      visitor: typesTo(seen, "visitor"),
      watcher: typesTo(seen, "watcher"),
    }).toStrictEqual({
      ana: ["state"],
      visitor: ["preview"],
      watcher: ["state"],
    });
  });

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

  it("can retry creation after a failed save", async () => {
    const h = await harness({ create: false });
    h.store.fail("save");

    await expect(h.room().create("ABCDE")).rejects.toThrow(
      h.store.storageFailure
    );
    expect(h.exists()).toBeFalsy();
    await expect(h.room().create("ABCDE")).resolves.toBeTruthy();
    await expect(h.room().create("ABCDE")).resolves.toBeFalsy();
    expect(h.stored().code).toBe("ABCDE");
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
  it.each(["Ana", "", "Someone else"])(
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

  it("lets the token back into a Room locked since the join", async () => {
    const h = await harness();
    await h.join("host", "Host");
    const token = crypto.randomUUID();
    await lostJoin(h, "ben-tab", "Ben", token);
    await h.send("host", { locked: true, type: "configure" });

    const retried = await h.join("ben-tab-2", "Ben", token);

    expect(h.stored().game.players).toMatchObject([
      { name: "Host" },
      { connected: true, id: retried.playerId, name: "Ben" },
    ]);
    h.connect("cara-tab");
    await expect(
      h.send("cara-tab", {
        name: "Cara",
        token: crypto.randomUUID(),
        type: "join",
      })
    ).resolves.toMatchObject({
      "cara-tab": [
        {
          message: "This room is locked. Ask the host to unlock it.",
          type: "error",
        },
      ],
    });
  });

  it("lets the token back into a Room its own join filled", async () => {
    const h = await harness();
    const host = await h.join("host", "Host");

    while (h.stored().game.players.length < MAX_PLAYERS - 1) {
      await h.send("host", { type: "addBot" });
    }

    const token = crypto.randomUUID();
    await lostJoin(h, "ben-tab", "Ben", token);
    expect(h.stored().game.players).toHaveLength(MAX_PLAYERS);

    const retried = await h.join("ben-tab-2", "Ben", token);

    expect(h.stored().game.players).toHaveLength(MAX_PLAYERS);
    expect(player(h, retried.playerId)).toMatchObject({
      connected: true,
      name: "Ben",
    });
    expect(h.stored().game.hostId).toBe(host.playerId);
  });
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

  it("keeps a Seat and its token when an explicit leave fails to clear the Room", async () => {
    const h = await harness();
    const host = await h.join("host", "Host");
    await h.send("host", { type: "addBot" });
    h.store.fail("clear");

    await h.send("host", { type: "leave" });
    expect(h.exists()).toBeTruthy();
    expect(h.admission("host")).toHaveProperty("playerId", host.playerId);

    await expect(
      h.join("sibling", "Sibling", host.token)
    ).resolves.toMatchObject({ playerId: host.playerId, token: host.token });
    await h.send("host", { type: "leave" });
    expect(h.exists()).toBeFalsy();
    expect(closesOf(h.socket("sibling"))).toStrictEqual([
      ROOM_REMOVED_CLOSE_CODE,
    ]);
  });

  it("retries idle expiry after a failed clear with a visitor still connected", async () => {
    const h = await harness();
    h.advance(IDLE_EXPIRY_MS);
    h.connect("visitor");
    h.store.fail("clear");

    await expect(h.alarm()).rejects.toThrow(h.store.storageFailure);
    expect(h.exists()).toBeTruthy();
    expect(closesOf(h.socket("visitor"))).toStrictEqual([]);

    await h.alarm();
    expect(h.exists()).toBeFalsy();
    expect(closesOf(h.socket("visitor"))).toStrictEqual([
      ROOM_MISSING_CLOSE_CODE,
    ]);
  });

  it("retries presence after a departure's save fails", async () => {
    const h = await harness();
    await h.join("host", "Host");
    await h.join("guest", "Guest");
    h.store.fail("save");

    await expect(h.closed("host")).rejects.toThrow(h.store.storageFailure);
    expect(latestState(h, "guest").room.players[0]?.connected).toBeTruthy();

    await h.send("guest", { type: "sync" });
    expect(latestState(h, "guest").room.players[0]?.connected).toBeFalsy();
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

  it("takes the Host offline after a failed send and continues the broadcast if close also fails", async () => {
    const h = await harness();
    await h.join("host", "Host");
    const guest = await h.join("guest", "Guest");
    h.socket("host").failSend = true;
    h.socket("host").failClose = true;

    const seen = await h.send("guest", { text: "Hello", type: "chat" });

    const [chatted, departed] = statesIn(seen.guest ?? []);
    expect(chatted?.lists.log.entries).toMatchObject([{ text: "Hello" }]);
    expect(departed?.room.players[0]?.connected).toBeFalsy();
    expect(h.stored().hostLeftAt).toBeTypeOf("number");

    await h.send("host", { playerId: guest.playerId, type: "kick" });
    expect(h.stored().game.players).toHaveLength(2);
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

  it("confirms a committed move after a send failure and token rejoin", async () => {
    const h = await harness();
    const host = await h.join("host", "Host");
    await h.join("guest", "Guest");
    h.socket("host").failSend = true;

    await h.send("host", { requestId: requestId(1), type: "start" });

    expect(latestState(h, "guest").room.phase).not.toBe("lobby");
    await expect(h.join("returning", "", host.token)).resolves.toMatchObject({
      receipts: [requestId(1)],
      playerId: host.playerId,
      token: host.token,
    });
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

  it("queues and settles a departure when a connection vanishes before admission commits", async () => {
    const h = await harness();
    await h.join("host", "Host");
    h.connect("visitor");
    h.store.onNextSave(() => {
      h.net.vanish("visitor");
    });

    await h.send("visitor", {
      name: "Visitor",
      token: crypto.randomUUID(),
      type: "join",
    });

    expect(latestState(h, "host").room.players).toMatchObject([
      { connected: true, name: "Host" },
      { connected: false, name: "Visitor" },
    ]);
    expect(h.reports).toStrictEqual([]);
  });

  it("flushes a Seat's departure when replying to a bad or rate-limited message fails to send", async () => {
    const h = await harness();
    const host = await h.join("host", "Host");
    await h.join("guest", "Guest");
    h.socket("host").failSend = true;
    h.socket("host").failClose = true;

    await h.traffic(async () => {
      await h.room().receive("host", "{not json");
    });

    expect(player(h, host.playerId).connected).toBeFalsy();
    expect(latestState(h, "guest").room.players[0]?.connected).toBeFalsy();
  });

  it("keeps a retired Seat retired when neither the retire mark nor close succeeds", async () => {
    const h = await harness();
    const host = await h.join("host", "Host");
    await h.join("guest", "Guest");
    h.socket("host").failAttach = true;
    h.socket("host").failClose = true;

    await h.traffic(async () => {
      await h.room().errored("host");
    });

    await h.restart();

    const repeat = await h.traffic(async () => {
      await h.room().closed("host");
    });

    const chatted = await h.send("guest", { text: "Hello", type: "chat" });

    expect(player(h, host.playerId).connected).toBeFalsy();
    expect(repeat).toStrictEqual({});
    expect(chatted.host).toBeUndefined();
  });
});
