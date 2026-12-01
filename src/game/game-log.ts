import * as v from "valibot";

import { setReaction } from "./chat-reactions";
import type { ChatReactions, ReactionEmoji } from "./chat-reactions";
import { GameError } from "./game-error";
import { GameEventSchema, logPlayerFields } from "./game-events";
import type { GameEvent } from "./game-events";
import { AvatarSchema, nonNegativeInteger } from "./schema";
import { clipText } from "./text";

/** The most log entries a Room keeps within a game. */
export const LOG_LIMIT = 1000;

/** UTF-8 JSON bytes for retained entries and reactions, including container overhead. */
export const LOG_BYTE_LIMIT = 256 * 1024;
export const CHAT_TEXT_LIMIT = { graphemes: 200, units: 6400 } as const;
export const CHAT_MAX_LENGTH = CHAT_TEXT_LIMIT.graphemes;
const LATEST_DATE_MS = 8_640_000_000_000_000;
const WHITESPACE = /\s+/gu;
const encoder = new TextEncoder();
const entryBytes = new WeakMap<LogEntry[], Map<number, number>>();
const reactionBucketBytes = new WeakMap<Map<string, ReactionEmoji>, number>();

const logEntryFields = {
  at: v.pipe(nonNegativeInteger, v.maxValue(LATEST_DATE_MS)),
  game: nonNegativeInteger,
  id: nonNegativeInteger,
  round: nonNegativeInteger,
};

const ChatEntrySchema = v.object({
  ...logEntryFields,
  from: v.object({
    ...logPlayerFields,
    avatar: AvatarSchema,
  }),
  text: v.string(),
});

const EventEntrySchema = v.object({
  ...logEntryFields,
  event: GameEventSchema,
});

export const LogEntrySchema = v.union([ChatEntrySchema, EventEntrySchema]);

/** A chat message, with its sender's name and avatar at the time. */
export type ChatEntry = v.InferOutput<typeof ChatEntrySchema>;

/** Something that happened in the game. */
export type EventEntry = v.InferOutput<typeof EventEntrySchema>;

/**
 * A chat message or game event. `at` is in epoch milliseconds, and `game`
 * counts this room's games from 1, with 0 before the first game starts.
 */
export type LogEntry = v.InferOutput<typeof LogEntrySchema>;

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

const retainedBytes = (state: GameLogState, entry: LogEntry) => {
  const sizes = entryBytes.get(state.log) ?? new Map<number, number>();
  const cached = sizes.get(entry.id);
  const bytes = cached ?? encoder.encode(JSON.stringify(entry)).byteLength;

  if (cached === undefined) {
    sizes.set(entry.id, bytes);
    entryBytes.set(state.log, sizes);
  }

  const reactions = state.chatReactions.get(entry.id);

  if (!reactions) {
    return bytes + 1;
  }

  let reactionBytes = reactionBucketBytes.get(reactions);

  if (reactionBytes === undefined) {
    reactionBytes = encoder.encode(
      JSON.stringify({ [entry.id]: Object.fromEntries(reactions) })
    ).byteLength;
    reactionBucketBytes.set(reactions, reactionBytes);
  }

  return bytes + 1 + reactionBytes;
};

/**
 * Carries cached byte sizes from `from` to `to`, a `structuredClone` of it, so
 * the clone's next trim doesn't re-encode the whole retained log. Entries never
 * change once appended, and every reaction change drops its bucket's size.
 */
export const carryLogSizes = (from: GameLogState, to: GameLogState) => {
  const sizes = entryBytes.get(from.log);

  if (sizes) {
    entryBytes.set(to.log, new Map(sizes));
  }

  for (const [messageId, reactions] of from.chatReactions) {
    const bytes = reactionBucketBytes.get(reactions);
    const copy = to.chatReactions.get(messageId);

    if (bytes !== undefined && copy) {
      reactionBucketBytes.set(copy, bytes);
    }
  }
};

const trimLog = (state: GameLogState) => {
  let bytes = "[]{}".length;
  let kept = 0;

  while (kept < LOG_LIMIT) {
    const entry = state.log.at(-1 - kept);

    if (!entry) {
      break;
    }

    bytes += retainedBytes(state, entry);

    if (bytes > LOG_BYTE_LIMIT) {
      break;
    }

    kept += 1;
  }

  for (const removed of state.log.splice(0, state.log.length - kept)) {
    entryBytes.get(state.log)?.delete(removed.id);
    state.chatReactions.delete(removed.id);
  }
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

  trimLog(state);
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
  const reactions = state.chatReactions.get(messageId);

  if (reactions) {
    reactionBucketBytes.delete(reactions);
  }

  trimLog(state);
};

/** An evicted player can no longer change or keep reactions in the Room. */
export const removeChatReactions = (state: GameLogState, playerId: string) => {
  for (const [messageId, byPlayer] of state.chatReactions) {
    if (byPlayer.delete(playerId)) {
      reactionBucketBytes.delete(byPlayer);
    }

    if (byPlayer.size === 0) {
      state.chatReactions.delete(messageId);
    }
  }
};
