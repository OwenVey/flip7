import { describe, expect, it } from "vite-plus/test";

import { harness } from "../test/room-harness";
import { isChat } from "./game-log";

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
