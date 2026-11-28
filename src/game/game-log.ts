import { setReaction } from "./chat-reactions";
import type { ChatReactions, ReactionEmoji } from "./chat-reactions";
import { GameError } from "./game-error";
import type { GameEvent, LogPlayer } from "./game-events";
import type { Player } from "./player";
import { clipText } from "./text";

/** The most log entries a Room keeps within a game. */
export const LOG_LIMIT = 1000;
export const CHAT_TEXT_LIMIT = { graphemes: 200, units: 6400 } as const;
export const CHAT_MAX_LENGTH = CHAT_TEXT_LIMIT.graphemes;
const WHITESPACE = /\s+/gu;

export interface LogEntryBase {
  /** Epoch milliseconds. */
  at: number;
  /** Which game in this room, counting from 1; 0 before the first game starts. */
  game: number;
  id: number;
  round: number;
}

/** A chat message, with its sender's name and avatar at the time. */
export interface ChatEntry extends LogEntryBase {
  from: LogPlayer & Pick<Player, "avatar">;
  text: string;
}

/** Something that happened in the game. */
export interface EventEntry extends LogEntryBase {
  event: GameEvent;
}

export type LogEntry = ChatEntry | EventEntry;

export const isChat = (entry: LogEntry) => "from" in entry;

export interface GameLogState {
  /** This game's log, oldest first. Cleared when a game starts. */
  log: LogEntry[];
  chatReactions: ChatReactions;
  /** The id of the newest log entry. Never reset, so ids stay unique for the life of the room. */
  logSeq: number;
  /** `logSeq` when the log was last cleared. */
  logClearedAt: number;
}

type LogContext = GameLogState & { games: number; round: number };

export const initialGameLog = () => {
  const state: GameLogState = {
    chatReactions: new Map(),
    log: [],
    logClearedAt: 0,
    logSeq: 0,
  };

  return state;
};

export const clearGameLog = (state: GameLogState) => {
  state.log = [];
  state.chatReactions.clear();
  state.logClearedAt = state.logSeq;
};

const record = (
  state: LogContext,
  entry: Pick<ChatEntry, "from" | "text"> | Pick<EventEntry, "event">
) => {
  state.logSeq += 1;
  state.log.push({
    ...entry,
    at: Date.now(),
    game: state.games,
    id: state.logSeq,
    round: state.round,
  });

  if (state.log.length > LOG_LIMIT) {
    for (const removed of state.log.splice(0, state.log.length - LOG_LIMIT)) {
      state.chatReactions.delete(removed.id);
    }
  }
};

/** Records a game event in the log. */
export const recordGameEvent = (state: LogContext, event: GameEvent) => {
  record(state, { event });
};

export const appendChat = (
  state: LogContext,
  player: ChatEntry["from"],
  raw: string
) => {
  const text = clipText(
    raw.replaceAll(WHITESPACE, " ").trim(),
    CHAT_TEXT_LIMIT
  );

  if (text === "") {
    throw new GameError("Type a message first.");
  }

  record(state, {
    from: { avatar: player.avatar, id: player.id, name: player.name },
    text,
  });
};

export const setChatReaction = (
  state: GameLogState,
  playerId: string,
  messageId: number,
  emoji: ReactionEmoji | null
) => {
  const message = state.log.find((entry) => entry.id === messageId);

  if (!message || !isChat(message)) {
    throw new GameError("That chat message is no longer available.");
  }

  setReaction(state.chatReactions, messageId, playerId, emoji);
};
