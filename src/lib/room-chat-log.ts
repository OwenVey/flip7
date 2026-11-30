import { createSignal } from "solid-js";

import type { MessageReactions, ReactionEmoji } from "../game/chat-reactions";
import type { LogPlayer } from "../game/game-events";
import type { LogEntry } from "../game/game-log";
import type { RoomView } from "../game/protocol";
import { createChatLogRounds } from "./chat-log-projection";
import { createChatLogReads } from "./chat-log-reads";
import type { ChatControls } from "./room-connection";
import type { TableSheets } from "./table-sheets";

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

interface Tap {
  emoji: ReactionEmoji | null;
  id: number;
}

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

/**
 * The room's Chat & Log for one viewer: the draft, one read state, and
 * its sheet from the Room's Table sheets. Create it once per Room so the
 * draft and unread position carry over from the lobby to the table and
 * between layouts.
 */
export const createRoomChatLog = (source: RoomChatLogSource) => {
  const { sheets } = source;

  const { visible, newFrom, ...reads } = createChatLogReads({
    log: source.log,
    playerId: source.playerId,
    shown: () => !sheets.inSheet() || sheets.chatOpen(),
  });

  return {
    chat: () => (source.playerId() === null ? undefined : source.chat),
    draft: createSignal(""),
    inSheet: sheets.inSheet,
    players: source.players,
    reads,
    reactions: createReactions(source),
    rounds: createChatLogRounds({
      log: source.log,
      newFrom,
      round: source.round,
      visible,
    }),
    setSheetOpen: sheets.setChatOpen,
    sheetOpen: sheets.chatOpen,
    typing: source.typing,
  };
};

export type RoomChatLog = ReturnType<typeof createRoomChatLog>;
