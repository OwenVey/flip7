import { afterEach, describe, expect, it, vi } from "vitest";

import { toReactionsView } from "./chat-reactions";
import { GameError } from "./game-error";
import {
  appendChat,
  carryLogSizes,
  CHAT_MAX_LENGTH,
  clearGameLog,
  initialGameLog,
  LOG_BYTE_LIMIT,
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
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it("keeps a consecutive suffix within the combined UTF-8 budget", () => {
    const state = makeLog();
    const text = `界${"\u0301".repeat(31)}`.repeat(CHAT_MAX_LENGTH);

    appendChat(state, ana, "oldest");
    const oldestId = state.logSeq;
    setChatReaction(state, ben.id, oldestId, "🎉");

    for (let count = 0; count < 30; count += 1) {
      appendChat(state, ana, text);
      setChatReaction(state, ben.id, state.logSeq, "❤️");
    }

    const encoder = new TextEncoder();
    const reactions = toReactionsView(state.chatReactions);

    const combined = encoder.encode(
      JSON.stringify(state.log) + JSON.stringify(reactions)
    ).byteLength;

    expect(combined).toBeLessThanOrEqual(LOG_BYTE_LIMIT);
    expect(combined + encoder.encode(text).byteLength).toBeGreaterThan(
      LOG_BYTE_LIMIT
    );
    expect(Object.keys(reactions).map(Number)).toStrictEqual(
      state.log.map(({ id }) => id)
    );
    expect(state.log.map(({ id }) => id)).toStrictEqual(
      Array.from(
        { length: state.log.length },
        (_, index) => state.logSeq - state.log.length + 1 + index
      )
    );
    expect(state).toMatchObject({ logClearedAt: 0, logSeq: 31 });
  });

  it("trims entries when reactions alone push history over budget", () => {
    const state = makeLog();
    const text = `界${"\u0301".repeat(31)}`.repeat(CHAT_MAX_LENGTH);

    for (let count = 0; count < 20; count += 1) {
      appendChat(state, ana, text);
    }

    expect(state.log[0]?.id).toBe(1);
    setChatReaction(state, ana.id, 1, "👍");

    for (let count = 0; count < 16; count += 1) {
      const playerId = `12345678-1234-4123-8123-${String(count).padStart(12, "0")}`;
      setChatReaction(state, playerId, 20, "❤️");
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

    while (room.state.log[0]?.id === 1) {
      added += 1;
      const playerId = reactor(added);
      room.step((state) => {
        setChatReaction(state, playerId, state.logSeq, "❤️");
      });
    }

    room.step((state) => {
      setChatReaction(state, reactor(1), state.logSeq, "😮");
    });

    for (let count = 1; count <= added; count += 1) {
      room.step((state) => {
        removeChatReactions(state, reactor(count));
      });
    }

    const oldest = room.state.log[0]?.id;

    while (room.state.log[0]?.id === oldest) {
      room.step((state) => {
        appendChat(state, ben, "gg");
      });
    }

    room.step((state) => {
      setChatReaction(state, ben.id, state.logSeq, null);
    });

    for (let count = 0; count < 3; count += 1) {
      room.step((state) => {
        appendChat(state, ana, bigText);
      });
    }

    room.step((state) => {
      recordGameEvent(state, { type: "gameAbandoned" });
    });

    expect(added).toBeGreaterThan(0);
    expect(room.state.log[0]?.id).toBeGreaterThan(2);
  });

  it("keeps each Room's sizes apart when their entry ids overlap", () => {
    const small = lockstep();
    const large = lockstep();

    for (let count = 0; count < 25; count += 1) {
      small.step((state) => {
        appendChat(state, ana, "hi");
        setChatReaction(state, ben.id, state.logSeq, "👍");
      });
      large.step((state) => {
        appendChat(state, ana, bigText);
        setChatReaction(state, ben.id, state.logSeq, "🎉");
      });
    }

    expect(small.state.log[0]?.id).toBe(1);
    expect(large.state.log[0]?.id).toBeGreaterThan(1);
  });

  it("encodes only the new entry when a cloned log with carried sizes grows", () => {
    const state = makeLog();

    for (let count = 0; count < 19; count += 1) {
      appendChat(state, ana, bigText);
      setChatReaction(state, ben.id, state.logSeq, "👍");
    }

    const carried = structuredClone(state);
    carryLogSizes(state, carried);
    const encode = vi.spyOn(TextEncoder.prototype, "encode");

    appendChat(carried, ana, "hello");
    expect(encode).toHaveBeenCalledOnce();

    encode.mockClear();
    appendChat(structuredClone(state), ana, "hello");
    expect(encode.mock.calls.length).toBeGreaterThan(state.log.length);
  });
});
