import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vite-plus/test";

import type { GameEvent } from "../game/game-events";
import type { ChatEntry, EventEntry, LogEntry } from "../game/game-log";
import type { RoomView } from "../game/protocol";
import { itemAt } from "../test/item-at";
import { createRoomChatLog } from "./room-chat-log";
import type { ChatLogRound } from "./room-chat-log";
import { createTableSheets } from "./table-sheets";

const setup = (
  options: {
    inSheet?: boolean;
    log?: LogEntry[];
    round?: number;
    sends?: boolean;
  } = {}
) => {
  const answers: ((accepted: boolean) => void)[] = [];
  const [confirmed, setConfirmed] = createSignal<RoomView["reactions"]>({});
  const [log, setLog] = createSignal<LogEntry[]>(options.log ?? []);
  const [round, setRound] = createSignal(options.round ?? 0);
  const sent: string[] = [];

  const { chatLog, sheets } = createRoot(() => {
    const tableSheets = createTableSheets({
      inSheet: () => options.inSheet === true,
      prompt: () => null,
    });

    return {
      chatLog: createRoomChatLog({
        chat: {
          react: async () => {
            const { promise, resolve } = Promise.withResolvers<boolean>();
            answers.push(resolve);

            return await promise;
          },
          send: (text) => {
            sent.push(text);

            return options.sends ?? true;
          },
          typing: () => {},
        },
        sheets: tableSheets,
        log,
        playerId: () => "a",
        players: () => [],
        reactions: confirmed,
        round,
        typing: () => [],
      }),
      sheets: tableSheets,
    };
  });

  flush();

  const answer = async (
    index: number,
    accepted: boolean,
    next?: RoomView["reactions"]
  ) => {
    if (next) {
      setConfirmed(next);
    }

    answers[index]?.(accepted);
    await Promise.resolve();
    flush();
  };

  const scrollUp = () => {
    chatLog.scrolled({ atEnd: false, sticking: false });
    flush();
  };

  return {
    answer,
    chatLog,
    reactions: chatLog.reactions,
    scrollUp,
    sent,
    setLog,
    setRound,
    sheets,
  };
};

const player = { avatar: 1, id: "b", name: "Ben" };

const chatEntry = (id: number, round = 1, game = 1, text = "Nice!") =>
  ({
    at: id * 1000,
    from: player,
    game,
    id,
    round,
    text,
  }) satisfies ChatEntry;

const happened = (id: number, event: GameEvent, round = 1) =>
  ({ at: id * 1000, event, game: 1, id, round }) satisfies EventEntry;

const roundOver = (id: number, round = 1) =>
  happened(id, { scores: [], tiedAt: null, type: "roundOver" }, round);

const roundStarted = (id: number, round: number) =>
  happened(
    id,
    { dealer: { id: "b", name: "Ben" }, type: "roundStarted" },
    round
  );

const stayed = (points: number) =>
  ({
    by: { kind: "player" },
    player: { id: "b", name: "Ben" },
    points,
    type: "stayed",
  }) satisfies GameEvent;

const settledRound = roundOver(3);

const marker = (round: ChatLogRound) => ({
  newAboveHeading: round.newAboveHeading(),
  newBeforeRow: round.newBeforeRow(),
  open: round.open(),
});

describe("Chat & Log projection", () => {
  it("moves New from the heading back to the first unread event when unfolded", () => {
    const { chatLog, scrollUp, setLog, setRound } = setup();
    setRound(1);
    setLog([chatEntry(1), chatEntry(2)]);
    flush();

    scrollUp();
    setLog([chatEntry(1), chatEntry(2), settledRound]);
    flush();

    const shown = () => itemAt(chatLog.rounds(), 0);
    expect(marker(shown())).toStrictEqual({
      newAboveHeading: false,
      newBeforeRow: 3,
      open: true,
    });

    setRound(2);
    setLog([chatEntry(1), chatEntry(2), settledRound, chatEntry(4, 2)]);
    flush();

    expect(marker(shown())).toStrictEqual({
      newAboveHeading: true,
      newBeforeRow: undefined,
      open: false,
    });
    expect(
      shown()
        .rows()
        .map(({ entry }) => entry.id)
    ).toStrictEqual([1, 2]);

    shown().setOpen(true);
    flush();

    expect(marker(shown())).toStrictEqual({
      newAboveHeading: false,
      newBeforeRow: 3,
      open: true,
    });
    expect(itemAt(chatLog.rounds(), 1).newBeforeRow()).toBeUndefined();
  });

  it("keeps a chat marker on its row in a folded round", () => {
    const { chatLog, scrollUp, setLog, setRound } = setup();
    setRound(1);
    setLog([chatEntry(1)]);
    flush();

    scrollUp();
    setRound(2);
    setLog([chatEntry(1), chatEntry(2), settledRound, chatEntry(4, 2)]);
    flush();

    expect(marker(itemAt(chatLog.rounds(), 0))).toStrictEqual({
      newAboveHeading: false,
      newBeforeRow: 2,
      open: false,
    });
  });

  it("puts New above a folded round whose first unread entry is an event", () => {
    const { chatLog, scrollUp, setLog } = setup({ log: [roundStarted(1, 1)] });

    scrollUp();
    setLog([roundStarted(1, 1), roundOver(2), roundStarted(3, 2)]);
    flush();

    expect(chatLog.newEntries()).toBe(2);
    expect(itemAt(chatLog.rounds(), 0).newAboveHeading()).toBeTruthy();
  });

  it("keeps round headings without merging chat runs across hidden game events", () => {
    const { chatLog, setLog, setRound } = setup();
    setRound(1);
    setLog([
      chatEntry(1, 0),
      chatEntry(2),
      settledRound,
      chatEntry(4),
      chatEntry(5),
      chatEntry(6, 1, 2),
    ]);
    chatLog.setFilter("Chat");
    flush();

    const rounds = chatLog.rounds();
    expect(rounds.map(({ heading }) => heading)).toStrictEqual([
      "Before the game",
      "Round 1",
      "Game 2 · Round 1",
    ]);
    const round = itemAt(rounds, 1);
    expect(round.collapsible).toBeFalsy();
    expect(
      round.rows().map(({ continuation, entry }) => [entry.id, continuation])
    ).toStrictEqual([
      [2, false],
      [4, false],
      [5, true],
    ]);
  });

  it("keeps the viewer's fold choice for the round that just finished", () => {
    const { chatLog } = setup({
      log: [roundStarted(1, 1), chatEntry(2), roundOver(3)],
      round: 1,
    });

    const finished = () => itemAt(chatLog.rounds(), 0);
    expect(finished().open()).toBeTruthy();

    finished().setOpen(false);
    flush();

    expect(finished().open()).toBeFalsy();
    expect(
      finished()
        .rows()
        .map(({ entry }) => entry.id)
    ).toStrictEqual([2]);
  });
});

const newAfterRestore = (restoredEvent: GameEvent) => {
  const { chatLog, scrollUp, setLog } = setup({
    log: [
      chatEntry(8, 1, 1, "retained"),
      happened(9, stayed(5)),
      chatEntry(10, 1, 1, "original"),
    ],
  });

  scrollUp();
  setLog([
    chatEntry(8, 1, 1, "retained"),
    happened(9, restoredEvent),
    chatEntry(10, 1, 1, "replacement"),
  ]);
  flush();

  return chatLog.newEntries();
};

describe("Chat & Log restores", () => {
  it("keeps a game event seen when an older save restores it unchanged", () => {
    expect(newAfterRestore(stayed(5))).toBe(1);
  });

  it("counts a game event as new when an older save replaces it under the same ID", () => {
    expect(newAfterRestore(stayed(8))).toBe(2);
  });
});

describe("Chat & Log follow and New", () => {
  it("clears New when the viewer sends a message", () => {
    const { chatLog, scrollUp, sent, setLog } = setup({ log: [chatEntry(1)] });

    scrollUp();
    setLog([chatEntry(1), chatEntry(2)]);
    flush();

    expect(itemAt(chatLog.rounds(), 0).newBeforeRow()).toBe(2);

    expect(chatLog.chat()?.send("hi")).toBeTruthy();
    flush();

    expect(sent).toStrictEqual(["hi"]);
    expect(itemAt(chatLog.rounds(), 0).newBeforeRow()).toBeUndefined();
  });

  it("keeps New when a message fails to send", () => {
    const { chatLog, scrollUp, setLog } = setup({
      log: [chatEntry(1)],
      sends: false,
    });

    scrollUp();
    setLog([chatEntry(1), chatEntry(2)]);
    flush();

    expect(chatLog.chat()?.send("hi")).toBeFalsy();
    flush();

    expect(itemAt(chatLog.rounds(), 0).newBeforeRow()).toBe(2);
  });

  it("stays above a round unfolded while following, until the view settles at the end", () => {
    const { chatLog } = setup({
      log: [chatEntry(1), roundOver(2), roundStarted(3, 2)],
      round: 2,
    });

    chatLog.scrolled({ atEnd: true, sticking: true });
    flush();
    expect(chatLog.stickToEnd()).toBeTruthy();

    itemAt(chatLog.rounds(), 0).setOpen(true);
    flush();
    expect(chatLog.stickToEnd()).toBeFalsy();

    chatLog.scrolled({ atEnd: true, sticking: false });
    flush();
    expect(chatLog.stickToEnd()).toBeFalsy();

    chatLog.unfoldSettled(false);
    flush();
    expect(chatLog.stickToEnd()).toBeFalsy();

    chatLog.scrolled({ atEnd: false, sticking: false });
    chatLog.scrolled({ atEnd: true, sticking: false });
    flush();
    expect(chatLog.stickToEnd()).toBeTruthy();
  });

  it("follows again when an unfolded round leaves the view at the end", () => {
    const { chatLog } = setup({
      log: [chatEntry(1), roundOver(2), roundStarted(3, 2)],
      round: 2,
    });

    chatLog.scrolled({ atEnd: true, sticking: true });
    itemAt(chatLog.rounds(), 0).setOpen(true);
    flush();
    expect(chatLog.stickToEnd()).toBeFalsy();

    chatLog.unfoldSettled(true);
    flush();
    expect(chatLog.stickToEnd()).toBeTruthy();
  });

  it("keeps following when a round is unfolded while scrolled up", () => {
    const { chatLog, scrollUp } = setup({
      log: [chatEntry(1), roundOver(2), roundStarted(3, 2)],
      round: 2,
    });

    scrollUp();
    itemAt(chatLog.rounds(), 0).setOpen(true);
    flush();

    expect(chatLog.stickToEnd()).toBeTruthy();
  });

  it("follows the end and clears New when the filter changes", () => {
    const { chatLog, setLog } = setup({
      log: [chatEntry(1), roundOver(2), roundStarted(3, 2)],
      round: 2,
    });

    chatLog.scrolled({ atEnd: true, sticking: true });
    itemAt(chatLog.rounds(), 0).setOpen(true);
    chatLog.scrolled({ atEnd: false, sticking: false });
    setLog([chatEntry(1), roundOver(2), roundStarted(3, 2), chatEntry(4, 2)]);
    flush();

    expect(itemAt(chatLog.rounds(), 1).newBeforeRow()).toBe(4);

    chatLog.setFilter("Chat");
    flush();

    expect(chatLog.filter()).toBe("Chat");
    expect(chatLog.stickToEnd()).toBeTruthy();
    expect(chatLog.rounds().map((round) => round.newBeforeRow())).toStrictEqual(
      [undefined, undefined]
    );
  });
});

describe("Chat & Log unread", () => {
  it("counts unread chat on the sheet's Chat filter while scrolled up", () => {
    const { chatLog, scrollUp, setLog, sheets } = setup({
      inSheet: true,
      log: [roundStarted(1, 1)],
    });

    sheets.setChatOpen(true);
    flush();
    scrollUp();
    setLog([roundStarted(1, 1), chatEntry(2)]);
    flush();

    expect(chatLog.unreadChats()).toBe(1);
    expect(chatLog.badges()).toStrictEqual({ chatFilter: 1, heading: 0 });
  });

  it("counts unread chat on the panel heading, and on the Chat filter under Game", () => {
    const { chatLog, scrollUp, setLog } = setup({ log: [roundStarted(1, 1)] });

    scrollUp();
    setLog([roundStarted(1, 1), chatEntry(2)]);
    flush();

    expect(chatLog.badges()).toStrictEqual({ chatFilter: 0, heading: 1 });

    chatLog.setFilter("Game");
    flush();

    expect(chatLog.unreadChats()).toBe(1);
    expect(chatLog.badges()).toStrictEqual({ chatFilter: 1, heading: 0 });
  });

  it("reads chat that arrives while the panel follows the end", () => {
    const { chatLog, setLog } = setup({ log: [roundStarted(1, 1)] });

    chatLog.scrolled({ atEnd: true, sticking: true });
    setLog([roundStarted(1, 1), chatEntry(2)]);
    flush();

    expect(chatLog.unreadChats()).toBe(0);
    expect(chatLog.badges()).toStrictEqual({ chatFilter: 0, heading: 0 });
  });

  it("counts chat as unread while its sheet is closed", () => {
    const { chatLog, setLog } = setup({
      inSheet: true,
      log: [roundStarted(1, 1)],
    });

    chatLog.scrolled({ atEnd: true, sticking: true });
    setLog([roundStarted(1, 1), chatEntry(2)]);
    flush();

    expect(chatLog.unreadChats()).toBe(1);
  });

  it("shows chat only while its panel is in view and the filter isn't Game", () => {
    const { chatLog, sheets } = setup({ inSheet: true });

    expect(chatLog.chatShown()).toBeFalsy();

    sheets.setChatOpen(true);
    flush();
    expect(chatLog.chatShown()).toBeTruthy();

    chatLog.setFilter("Game");
    flush();
    expect(chatLog.chatShown()).toBeFalsy();

    chatLog.setFilter("Chat");
    flush();
    expect(chatLog.chatShown()).toBeTruthy();
  });
});

describe("Chat & Log spotlight", () => {
  it("highlights one player at a time and clears", () => {
    const { chatLog } = setup();
    const ana = { id: "a", name: "Ana" };
    const ben = { id: "b", name: "Ben" };

    chatLog.spotlight.toggle(ana);
    flush();
    expect(chatLog.spotlight.player()).toStrictEqual(ana);
    expect(chatLog.spotlight.has("a")).toBeTruthy();

    chatLog.spotlight.toggle(ben);
    flush();
    expect(chatLog.spotlight.has("a")).toBeFalsy();
    expect(chatLog.spotlight.has("b")).toBeTruthy();

    chatLog.spotlight.toggle(ben);
    flush();
    expect(chatLog.spotlight.player()).toBeNull();
  });

  it("clears the spotlight", () => {
    const { chatLog } = setup();

    chatLog.spotlight.toggle({ id: "a", name: "Ana" });
    chatLog.spotlight.clear();
    flush();

    expect(chatLog.spotlight.has("a")).toBeFalsy();
  });
});

describe("Chat & Log reactions", () => {
  it("shows a tap at once and drops it when the Room rejects it", async () => {
    const { answer, reactions } = setup();

    const tap = reactions.toggle(2, "👍");
    flush();

    expect(reactions.of(2)).toStrictEqual({ a: "👍" });

    await answer(0, false);
    await tap;

    expect(reactions.of(2)).toBeUndefined();
  });

  it("keeps a newer tap when an earlier one is answered first", async () => {
    const { answer, reactions } = setup();

    const first = reactions.toggle(2, "👍");
    const second = reactions.toggle(2, "🎉");
    flush();

    expect(reactions.mine(2)).toBe("🎉");

    await answer(0, true, { 2: { a: "👍" } });
    await first;

    expect(reactions.mine(2)).toBe("🎉");

    await answer(1, true, { 2: { a: "🎉" } });
    await second;

    expect(reactions.mine(2)).toBe("🎉");
  });

  it("removes the viewer's reaction when they tap it again", async () => {
    const { answer, reactions } = setup();
    await answer(-1, true, { 2: { a: "👍", b: "👍" } });

    const tap = reactions.toggle(2, "👍");
    flush();

    expect(reactions.of(2)).toStrictEqual({ b: "👍" });

    await answer(0, true, { 2: { b: "👍" } });
    await tap;

    expect(reactions.of(2)).toStrictEqual({ b: "👍" });
  });
});
