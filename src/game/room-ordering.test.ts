import { describe, expect, it } from "vite-plus/test";

import { framesOf } from "../test/room-adapters";
import { harness } from "../test/room-harness";
import { isChat } from "./game-log";

const requestId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const overlapping = async (options?: { create?: boolean }) => {
  const room = await harness(options);

  const overlap = async <A, B>(
    first: () => Promise<A>,
    second: () => Promise<B>
  ) => {
    const write = room.store.holdWrites();
    let secondResult: Promise<B>;
    const a = first();

    try {
      await Promise.race([write.started, Promise.allSettled([a])]);
      secondResult = second();
    } finally {
      write.release();
    }

    return await Promise.allSettled([a, secondResult]);
  };

  return { ...room, overlap };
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
        await h.send("ben-tab", {
          name: "Ben",
          token: crypto.randomUUID(),
          type: "join",
        });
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
      await h.send("ana-tab", {
        name: "Ana",
        token: crypto.randomUUID(),
        type: "join",
      });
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

  it("runs the next create after the first create rejects", async () => {
    const h = await overlapping({ create: false });
    h.store.fail("save");

    const results = await h.overlap(
      async () => await h.room().create("ABCDE"),
      async () => await h.room().create("FGHIJ")
    );

    expect(results).toStrictEqual([
      { reason: h.store.storageFailure, status: "rejected" },
      { status: "fulfilled", value: true },
    ]);
    expect(h.stored().code).toBe("FGHIJ");
  });
});
