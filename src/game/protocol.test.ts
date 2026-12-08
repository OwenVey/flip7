import { describe, expect, it } from "vite-plus/test";

import { addPlayer, createGame } from "./engine";
import { cleanName, parseServerMessage, toStateMessage } from "./protocol";

const game = createGame();

addPlayer(game, "a", "Ana", 1);

addPlayer(game, "b", "Ben", 1);

describe(cleanName, () => {
  it("keeps the joiners that hold emoji sequences and non-Latin words together", () => {
    expect(cleanName("👩🏽\u200D💻 Priya")).toBe("👩🏽\u200D💻 Priya");
    expect(cleanName("می\u200Cخواهم")).toBe("می\u200Cخواهم");
    expect(cleanName("क\u094D\u200Dष")).toBe("क\u094D\u200Dष");
    expect(cleanName("An\u200Da")).toBe("Ana");
  });
});

const state = () => toStateMessage("ABCDE", game, {}, 1);

const withLog = (entries: unknown[]) => {
  const message = state();
  const { log } = message.lists;

  return JSON.stringify({
    ...message,
    lists: { ...message.lists, log: { ...log, entries } },
  });
};

describe(parseServerMessage, () => {
  it("preserves incremental list updates", () => {
    const message = toStateMessage("ABCDE", game, { log: 1 });

    expect(message.lists.log.after).toBe(1);
    expect(parseServerMessage(JSON.stringify(message))).toStrictEqual(message);
  });

  const ana = { id: "a", name: "Ana" };
  const fields = { at: 0, game: 1, id: 90, round: 1 };
  const chatEntry = { ...fields, from: { ...ana, avatar: 1 }, text: "hi" };

  it.each([{ from: { ...ana, avatar: 0 } }])(
    "rejects corrupt chat %j",
    (changes) => {
      expect(
        parseServerMessage(withLog([{ ...chatEntry, ...changes }]))
      ).toBeNull();
    }
  );

  it("accepts a chat entry with an avatar, or none for a bot", () => {
    expect(
      parseServerMessage(
        withLog([
          { ...chatEntry, from: { avatar: 25, id: "a", name: "Ana" }, id: 90 },
          {
            ...chatEntry,
            from: { avatar: null, id: "b", name: "Ben" },
            id: 91,
          },
        ])
      )
    ).not.toBeNull();
  });
});
