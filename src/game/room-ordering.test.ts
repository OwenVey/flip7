import { describe, expect, it } from "vite-plus/test";

import { harness } from "../test/room-harness";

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
