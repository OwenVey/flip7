import {
  createEffect,
  createMemo,
  createProjection,
  createSignal,
} from "solid-js";

import type { MessageReactions, ReactionEmoji } from "../game/chat-reactions";
import type { LogPlayer } from "../game/game-events";
import { isChat } from "../game/game-log";
import type { LogEntry } from "../game/game-log";
import type { RoomView } from "../game/protocol";
import { createChatLogRounds } from "./chat-log-projection";
import { countChatsAfter } from "./game-log-entries";
import type { ChatControls } from "./room-connection";
import type { TableSheets } from "./table-sheets";

export const LOG_FILTERS = ["All", "Chat", "Game"] as const;

type LogFilter = (typeof LOG_FILTERS)[number];

interface RoomChatLogSource {
  chat: ChatControls;
  log: () => LogEntry[];
  playerId: () => string | null;
  reactions: () => RoomView["reactions"];
  players: () => readonly LogPlayer[];
  /** Other players typing a chat message, by player ID. */
  typing: () => readonly string[];
  /** Whether Chat & Log sits in a sheet, and whether that sheet is open. */
  sheets: Pick<TableSheets, "chatOpen" | "inSheet" | "setChatOpen">;
  /** The room's current round, 0 in the lobby. Its log stays unfolded until the next round starts. */
  round: () => number;
}

interface ScrollPosition {
  atEnd: boolean;
  sticking: boolean;
}

interface ReadPositions {
  limit: number;
  log: LogEntry[];
  readChatId: number;
  viewedId: number;
}

interface Tap {
  emoji: ReactionEmoji | null;
  id: number;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Compares fields of events already parsed at the wire.
const sameValue: (a: unknown, b: unknown) => boolean = (a, b) => {
  if (a === b) {
    return true;
  }

  if (
    !(a instanceof Object) ||
    !(b instanceof Object) ||
    Array.isArray(a) !== Array.isArray(b)
  ) {
    return false;
  }

  const fields = new Map(Object.entries(b));
  const entries = Object.entries(a);

  return (
    entries.length === fields.size &&
    entries.every(
      ([key, value]) => fields.has(key) && sameValue(value, fields.get(key))
    )
  );
};

const sameContent = (a: LogEntry, b: LogEntry) => {
  if (isChat(a) || isChat(b)) {
    return (
      isChat(a) && isChat(b) && a.text === b.text && a.from.id === b.from.id
    );
  }

  return sameValue(a.event, b.event);
};

const sameEntry = (a: LogEntry, b: LogEntry | undefined) =>
  a === b ||
  (b !== undefined &&
    a.id === b.id &&
    a.at === b.at &&
    a.game === b.game &&
    a.round === b.round &&
    sameContent(a, b));

const survivingReadLimit = (before: LogEntry[], log: LogEntry[]) => {
  const oldTail = before.at(-1);
  const tail = log.at(-1);

  if (!oldTail || before === log || (log[0]?.id ?? 0) > oldTail.id) {
    return Number.POSITIVE_INFINITY;
  }

  if (!tail) {
    return 0;
  }

  const formerTail = log.at(oldTail.id - tail.id - 1);

  if (tail.id >= oldTail.id && sameEntry(oldTail, formerTail)) {
    return Number.POSITIVE_INFINITY;
  }

  const oldEntries = new Map(before.map((entry) => [entry.id, entry]));

  return (
    log.findLast((entry) => sameEntry(entry, oldEntries.get(entry.id)))?.id ?? 0
  );
};

const withReaction = (
  reactions: MessageReactions | undefined,
  playerId: string,
  emoji: ReactionEmoji | null
) => {
  const others = Object.entries(reactions ?? {}).filter(
    ([id]) => id !== playerId
  );

  const shown: MessageReactions = Object.fromEntries(
    emoji === null ? others : [...others, [playerId, emoji]]
  );

  return shown;
};

const createReactions = (
  source: Pick<RoomChatLogSource, "chat" | "playerId" | "reactions">
) => {
  const [taps, setTaps] = createSignal<ReadonlyMap<number, Tap>>(new Map());
  let lastTap = 0;

  const of = (messageId: number) => {
    const confirmed = source.reactions()[messageId];
    const tap = taps().get(messageId);
    const playerId = source.playerId();

    return tap === undefined || playerId === null
      ? confirmed
      : withReaction(confirmed, playerId, tap.emoji);
  };

  const mine = (messageId: number) => {
    const playerId = source.playerId();

    return playerId === null ? undefined : of(messageId)?.[playerId];
  };

  const toggle = async (messageId: number, emoji: ReactionEmoji) => {
    lastTap += 1;

    const tap = {
      emoji: mine(messageId) === emoji ? null : emoji,
      id: lastTap,
    };

    setTaps((current) => new Map(current).set(messageId, tap));
    await source.chat.react(messageId, tap.emoji);
    setTaps((current) => {
      if (current.get(messageId)?.id !== tap.id) {
        return current;
      }

      const next = new Map(current);
      next.delete(messageId);

      return next;
    });
  };

  return { mine, of, toggle };
};

const createSpotlight = () => {
  const [player, setPlayer] = createSignal<LogPlayer | null>(null);

  const ids = createProjection<Partial<Record<string, true>>>(() => {
    const id = player()?.id;

    return id === undefined ? {} : { [id]: true };
  }, {});

  return {
    clear: () => {
      setPlayer(null);
    },
    has: (playerId: string) => ids[playerId] === true,
    player,
    toggle: (next: LogPlayer) => {
      setPlayer((current) => (current?.id === next.id ? null : next));
    },
  };
};

/**
 * The room's Chat & Log for one viewer: the draft, the filter, what's read
 * and New, whether the view follows the end, fold choices and the spotlight,
 * with its sheet from the Room's Table sheets. Create it once per Room so all
 * of that carries over from the lobby to the table and between layouts. The
 * view reports scroll facts through `scrolled` and `unfoldSettled`.
 */
export const createRoomChatLog = (source: RoomChatLogSource) => {
  const { sheets } = source;
  const [filter, setFilterValue] = createSignal<LogFilter>("All");

  let reported: ScrollPosition = {
    atEnd: true,
    sticking: true,
  };

  const [position, setPosition] = createSignal(reported);
  const [stickToEnd, setStickToEnd] = createSignal(true);
  const [newFrom, setNewFrom] = createSignal<number | undefined>();

  const [folds, setFolds] = createSignal<ReadonlyMap<string, boolean>>(
    new Map()
  );

  const shown = () => !sheets.inSheet() || sheets.chatOpen();
  const following = () => position().sticking;

  const visible = createMemo(() => {
    const log = source.log();
    const current = filter();

    if (current === "All") {
      return log;
    }

    return log.filter((entry) => isChat(entry) === (current === "Chat"));
  });

  const latestId = createMemo(() => visible().at(-1)?.id ?? 0);

  const watching = createMemo(() => shown() && position().atEnd && following());

  const readingChat = createMemo(() => watching() && filter() !== "Game");

  const readPositions = createMemo<ReadPositions>((previous) => {
    const log = source.log();
    const limit = survivingReadLimit(previous?.log ?? log, log);

    const readChatId = Math.min(
      previous?.readChatId ?? log.at(-1)?.id ?? 0,
      limit
    );

    return {
      limit,
      log,
      readChatId: readingChat() ? Math.max(readChatId, latestId()) : readChatId,
      viewedId: watching()
        ? latestId()
        : Math.min(previous?.viewedId ?? 0, limit),
    };
  });

  createEffect(
    () => readPositions().limit,
    (limit) => {
      if (Number.isFinite(limit)) {
        setNewFrom((marker) =>
          marker !== undefined && marker > limit ? undefined : marker
        );
      }
    }
  );

  const unreadChats = createMemo(() =>
    readingChat()
      ? 0
      : countChatsAfter(
          source.log(),
          source.playerId(),
          readPositions().readChatId
        )
  );

  const newEntries = createMemo(() =>
    following()
      ? 0
      : visible().filter((entry) => entry.id > readPositions().viewedId).length
  );

  const firstUnseen = createMemo(() =>
    following()
      ? undefined
      : visible().find((entry) => entry.id > readPositions().viewedId)?.id
  );

  createEffect(firstUnseen, (id) => {
    if (id !== undefined) {
      setNewFrom(id);
    }
  });

  createEffect(
    () => ({ id: latestId(), isFollowing: following() }),
    ({ id, isFollowing }, previous) => {
      if (isFollowing && previous?.isFollowing === true && id !== previous.id) {
        setNewFrom(undefined);
      }
    }
  );

  const badges = createMemo(
    () => {
      const unread = unreadChats();
      const game = filter() === "Game";

      return {
        chatFilter: sheets.inSheet() || game ? unread : 0,
        heading: sheets.inSheet() || game ? 0 : unread,
      };
    },
    {
      equals: (a, b) =>
        a.chatFilter === b.chatFilter && a.heading === b.heading,
    }
  );

  const chat: ChatControls = {
    ...source.chat,
    send: (text) => {
      const sent = source.chat.send(text);

      if (sent) {
        setNewFrom(undefined);
      }

      return sent;
    },
  };

  return {
    badges,
    chat: () => (source.playerId() === null ? undefined : chat),
    chatShown: () => shown() && filter() !== "Game",
    draft: createSignal(""),
    filter,
    inSheet: sheets.inSheet,
    newEntries,
    openViewport: () => {
      setStickToEnd(true);
    },
    playerId: source.playerId,
    players: source.players,
    reactions: createReactions(source),
    rounds: createChatLogRounds({
      folds: {
        choose: (key, open) => {
          if (open && reported.sticking) {
            setStickToEnd(false);
          }

          setFolds((current) => new Map(current).set(key, open));
        },
        chosen: (key) => folds().get(key),
      },
      log: source.log,
      newFrom,
      round: source.round,
      visible,
    }),
    scrolled: (next: ScrollPosition) => {
      if (next.atEnd && !reported.atEnd) {
        setStickToEnd(true);
      }

      reported = next;
      setPosition(next);
    },
    setFilter: (next: LogFilter) => {
      setNewFrom(undefined);
      setStickToEnd(true);
      setFilterValue(next);
    },
    setSheetOpen: sheets.setChatOpen,
    sheetOpen: sheets.chatOpen,
    spotlight: createSpotlight(),
    stickToEnd,
    typing: source.typing,
    unreadChats,
    unfoldSettled: (atEnd: boolean) => {
      if (atEnd) {
        setStickToEnd(true);
      }
    },
  };
};

export type RoomChatLog = ReturnType<typeof createRoomChatLog>;

export type { ChatLogRound } from "./chat-log-projection";
