import { setTimeout as nextTask } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import { closesOf, framesOf, memoryRoom } from "../test/room-adapters";
import type { ClientMessage } from "./client-message";
import { isChat } from "./game-log";
import { PROTOCOL_VERSION } from "./protocol";
import type { ServerMessage } from "./protocol";
import type { RoomDeps } from "./room";

const START = 1_000_000;

const requestId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const idle = async () => {
  await nextTask(0);
};

const overlapping = async ({ create = true } = {}) => {
  let ids = 0;
  const reports: string[] = [];

  const deps: RoomDeps = {
    newId: () => {
      ids += 1;

      return `id-${ids}`;
    },
    now: () => START,
    random: () => 0.5,
    report: (event) => {
      reports.push(event);
    },
  };

  const { net, room, store } = memoryRoom(deps);
  await room().load();

  if (create) {
    await room().create("ABCDE");
  }

  const connect = (id: string) => {
    const socket = net.open(id);
    room().connect(id, PROTOCOL_VERSION);

    return socket;
  };

  const send = async (id: string, message: ClientMessage) => {
    await room().receive(id, JSON.stringify(message));
  };

  const join = async (id: string, name: string) => {
    connect(id);
    await send(id, { name, token: null, type: "join" });

    const welcome = framesOf(net.socket(id)).find(
      (message): message is Extract<ServerMessage, { type: "welcome" }> =>
        message.type === "welcome"
    );

    if (!welcome) {
      throw new Error(`Expected ${id} to be welcomed`);
    }

    return welcome;
  };

  const overlap = async <A, B>(
    first: () => Promise<A>,
    second: () => Promise<B>
  ) => {
    store.holdWrites();
    const a = first();
    await idle();
    expect(store.heldWrites()).toBe(1);

    const b = second();
    await idle();
    store.releaseWrites();

    return await Promise.allSettled([a, b]);
  };

  const stored = () => {
    const record = store.record();

    if (!record) {
      throw new Error("Expected a saved Room");
    }

    return record;
  };

  return { connect, join, net, overlap, reports, room, send, store, stored };
};

describe("Room steps that overlap in storage", () => {
  it("keeps both chats when two players chat during one save", async () => {
    const h = await overlapping();
    await h.join("ana-tab", "Ana");
    await h.join("ben-tab", "Ben");

    await h.overlap(
      async () => {
        await h.send("ana-tab", { text: "first", type: "chat" });
      },
      async () => {
        await h.send("ben-tab", { text: "second", type: "chat" });
      }
    );

    const chats = h
      .stored()
      .game.log.filter(isChat)
      .map((entry) => entry.text);

    expect(chats).toStrictEqual(["first", "second"]);
  });

  it("keeps a joining player and the host's bot when they arrive during one save", async () => {
    const h = await overlapping();
    await h.join("ana-tab", "Ana");
    h.connect("ben-tab");

    await h.overlap(
      async () => {
        await h.send("ana-tab", { requestId: requestId(1), type: "addBot" });
      },
      async () => {
        await h.send("ben-tab", { name: "Ben", token: null, type: "join" });
      }
    );

    const { players } = h.stored().game;
    const ben = h.net.socket("ben-tab").attachment;

    expect(players.map(({ bot }) => bot)).toStrictEqual([false, true, false]);
    expect(players[2]?.name).toBe("Ben");
    expect(ben).toMatchObject({ playerId: players[2]?.id });
  });

  it("seats a connection once when it sends join twice during one save", async () => {
    const h = await overlapping();
    h.connect("ana-tab");

    const join = async () => {
      await h.send("ana-tab", { name: "Ana", token: null, type: "join" });
    };

    await h.overlap(join, join);

    const { players } = h.stored().game;

    const welcomed = framesOf(h.net.socket("ana-tab")).flatMap((message) =>
      message.type === "welcome" ? [message.playerId] : []
    );

    expect(players.map(({ id }) => id)).toStrictEqual([welcomed[0]]);
    expect(new Set(welcomed)).toStrictEqual(new Set([players[0]?.id]));
    expect(h.net.socket("ana-tab").attachment).toMatchObject({
      playerId: players[0]?.id,
    });
  });

  it("creates the Room once when two creates race its existence check", async () => {
    const h = await overlapping({ create: false });

    const [first, second] = await h.overlap(
      async () => await h.room().create("ABCDE"),
      async () => await h.room().create("ABCDE")
    );

    expect([first, second]).toStrictEqual([
      { status: "fulfilled", value: true },
      { status: "fulfilled", value: false },
    ]);
    expect(h.stored().code).toBe("ABCDE");
  });

  it("settles a departure once while a frame arrives during its save", async () => {
    const h = await overlapping();
    await h.join("ana-tab", "Ana");
    const ben = await h.join("ben-tab", "Ben");
    const { logSeq } = h.stored().game;

    h.net.drop("ben-tab");
    const before = framesOf(h.net.socket("ana-tab")).length;

    await h.overlap(
      async () => {
        await h.room().closed("ben-tab");
      },
      async () => {
        await h.send("ana-tab", { text: "still here?", type: "chat" });
      }
    );

    const { game } = h.stored();

    expect(game.players.find(({ id }) => id === ben.playerId)).toMatchObject({
      connected: false,
    });
    expect(game.log.filter(isChat).map(({ text }) => text)).toStrictEqual([
      "still here?",
    ]);
    expect(game.logSeq).toBe(logSeq + 1);
    expect(
      framesOf(h.net.socket("ana-tab"))
        .slice(before)
        .map(({ type }) => type)
    ).toStrictEqual(["state", "state"]);
  });

  it("runs the next step after an overlapping step fails to save", async () => {
    const h = await overlapping();
    await h.join("ana-tab", "Ana");
    h.store.fail("save");

    await h.overlap(
      async () => {
        await h.send("ana-tab", {
          requestId: requestId(1),
          type: "addBot",
        });
      },
      async () => {
        await h.send("ana-tab", { text: "after", type: "chat" });
      }
    );

    const { game } = h.stored();

    expect(h.reports).toStrictEqual(["room_message_failed"]);
    expect(game.players.map(({ bot }) => bot)).toStrictEqual([false]);
    expect(game.log.filter(isChat).map(({ text }) => text)).toStrictEqual([
      "after",
    ]);
    expect(closesOf(h.net.socket("ana-tab"))).toStrictEqual([]);
  });
});
