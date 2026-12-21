import { describe, expect, it } from "vite-plus/test";

import { GameError } from "./game-error";
import {
  appendChat,
  carryLogSizes,
  CHAT_MAX_LENGTH,
  initialGameLog,
  LOG_LIMIT,
  recordGameEvent,
  removeChatReactions,
  setChatReaction,
} from "./game-log";

const ana = { avatar: 1, id: "ana", name: "Ana" };
const ben = { avatar: 2, id: "ben", name: "Ben" };

const makeLog = (games = 1, round = 1) => ({
  ...initialGameLog(),
  games,
  round,
});

const bigText = `界${"\u0301".repeat(31)}`.repeat(CHAT_MAX_LENGTH);

const reactor = (count: number) =>
  `12345678-1234-4123-8123-${String(count).padStart(12, "0")}`;

type Log = ReturnType<typeof makeLog>;

const lockstep = () => {
  let carried = makeLog();
  let fresh = makeLog();

  return {
    get state() {
      return carried;
    },
    step(change: (state: Log) => void) {
      const next = structuredClone(carried);
      carryLogSizes(carried, next);
      carried = next;
      fresh = structuredClone(fresh);
      change(carried);
      change(fresh);

      expect(carried.log.map(({ id }) => id)).toStrictEqual(
        fresh.log.map(({ id }) => id)
      );
      expect(carried.chatReactions).toStrictEqual(fresh.chatReactions);
    },
  };
};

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

  it("trims entries when reactions alone push history over budget", () => {
    const state = makeLog();

    for (let count = 0; count < 20; count += 1) {
      appendChat(state, ana, bigText);
    }

    expect(state.log[0]?.id).toBe(1);

    setChatReaction(state, ana.id, 1, "👍");

    for (let count = 0; count < 16; count += 1) {
      setChatReaction(state, reactor(count), 20, "❤️");
    }

    expect(state).toMatchObject({ logClearedAt: 0, logSeq: 20 });
    expect(state.log[0]?.id).toBe(2);
    expect(state.chatReactions.has(1)).toBeFalsy();
    expect(state.chatReactions.get(20)?.size).toBe(16);
  });

  it("trims a cloned log with carried sizes exactly as a freshly encoded one", () => {
    const room = lockstep();

    for (let count = 0; count < 18; count += 1) {
      room.step((state) => {
        appendChat(state, ana, bigText);
      });
      room.step((state) => {
        setChatReaction(state, ben.id, state.logSeq, "👍");
      });
    }

    let added = 0;

    while (added < LOG_LIMIT && room.state.log[0]?.id === 1) {
      added += 1;
      const playerId = reactor(added);
      room.step((state) => {
        setChatReaction(state, playerId, state.logSeq, "❤️");
      });
    }

    expect(room.state.log[0]?.id).toBe(2);

    const reactedMessageId = room.state.logSeq;

    room.step((state) => {
      setChatReaction(state, reactor(1), state.logSeq, "😮");
    });

    for (let count = 1; count <= added; count += 1) {
      room.step((state) => {
        removeChatReactions(state, reactor(count));
      });
    }

    const oldest = room.state.log[0]?.id;

    for (
      let count = 0;
      count < LOG_LIMIT && room.state.log[0]?.id === oldest;
      count += 1
    ) {
      room.step((state) => {
        appendChat(state, ben, "gg");
      });
    }

    expect(room.state.log[0]?.id).toBeGreaterThan(2);
    expect(room.state.chatReactions.get(reactedMessageId)?.get(ben.id)).toBe(
      "👍"
    );

    room.step((state) => {
      setChatReaction(state, ben.id, reactedMessageId, null);
    });

    for (let count = 0; count < 3; count += 1) {
      room.step((state) => {
        appendChat(state, ana, bigText);
      });
    }

    room.step((state) => {
      recordGameEvent(state, { type: "gameAbandoned" });
    });
  });
});
