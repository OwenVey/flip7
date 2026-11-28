import { describe, expect, it } from "vitest";

import { GameError } from "./game-error";
import {
  appendChat,
  CHAT_MAX_LENGTH,
  clearGameLog,
  initialGameLog,
  LOG_LIMIT,
  recordGameEvent,
  setChatReaction,
} from "./game-log";

const ana = { avatar: 1, id: "ana", name: "Ana" };
const ben = { avatar: 2, id: "ben", name: "Ben" };

const makeLog = (games = 1, round = 1) => ({
  ...initialGameLog(),
  games,
  round,
});

describe("Chat & Log", () => {
  it("normalizes whitespace, clips grapheme-safely, and rejects blank chat", () => {
    const state = makeLog(2, 3);

    expect(() => {
      appendChat(state, ana, "   \n\t ");
    }).toThrow(GameError);

    appendChat(state, ana, "  good   luck\n everyone ");
    expect(state.log.at(-1)).toMatchObject({
      from: ana,
      game: 2,
      id: 1,
      round: 3,
      text: "good luck everyone",
    });

    appendChat(state, ana, "👍🏽".repeat(CHAT_MAX_LENGTH + 1));
    expect(state.log.at(-1)).toMatchObject({
      id: 2,
      text: "👍🏽".repeat(CHAT_MAX_LENGTH),
    });
  });

  it("sets, updates, and clears reactions on chat entries and rejects non-chat targets", () => {
    const state = makeLog();
    recordGameEvent(state, { type: "gameAbandoned" });
    const eventId = state.logSeq;

    appendChat(state, ana, "hello");
    const messageId = state.logSeq;

    expect(() => {
      setChatReaction(state, ana.id, eventId, "👍");
    }).toThrow(GameError);
    expect(() => {
      setChatReaction(state, ana.id, 999, "👍");
    }).toThrow(GameError);

    setChatReaction(state, ana.id, messageId, "👍");
    setChatReaction(state, ben.id, messageId, "🎉");
    setChatReaction(state, ana.id, messageId, "❤️");

    expect(state.chatReactions).toStrictEqual(
      new Map([
        [
          messageId,
          new Map([
            [ana.id, "❤️"],
            [ben.id, "🎉"],
          ]),
        ],
      ])
    );

    setChatReaction(state, ana.id, messageId, null);
    setChatReaction(state, ben.id, messageId, null);
    expect(state.chatReactions.size).toBe(0);
  });

  it("clears entries and reactions while keeping log ids monotonic", () => {
    const state = makeLog();
    appendChat(state, ana, "first");
    setChatReaction(state, ben.id, state.logSeq, "👍");
    const lastSeq = state.logSeq;

    clearGameLog(state);

    expect(state.log).toStrictEqual([]);
    expect(state.chatReactions.size).toBe(0);
    expect(state.logClearedAt).toBe(lastSeq);
    expect(state.logSeq).toBe(lastSeq);

    state.games = 2;
    appendChat(state, ana, "second");
    expect(state.log[0]).toMatchObject({ game: 2, id: lastSeq + 1 });
  });

  it("prunes reactions for the chat a game event pushes past the log limit", () => {
    const state = makeLog();

    appendChat(state, ana, "oldest");
    const oldestId = state.logSeq;
    setChatReaction(state, ana.id, oldestId, "👍");

    appendChat(state, ana, "still here");
    const retainedId = state.logSeq;
    setChatReaction(state, ana.id, retainedId, "🎉");

    const event = { type: "gameAbandoned" } as const;

    for (let count = 0; count < LOG_LIMIT - 2; count += 1) {
      recordGameEvent(state, event);
    }

    expect(state.chatReactions.has(oldestId)).toBeTruthy();

    recordGameEvent(state, event);

    expect(state.log).toHaveLength(LOG_LIMIT);
    expect(state.log[0]?.id).toBe(retainedId);
    expect(state.chatReactions).toStrictEqual(
      new Map([[retainedId, new Map([[ana.id, "🎉"]])]])
    );
  });
});
