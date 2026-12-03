import * as v from "valibot";

import { FLIP_THREE_COUNT, projectActionCards } from "./action-card-resolution";
import { ADDITIVE_MODIFIER_VALUES } from "./cards";
import type { Card, HeldActionCard } from "./cards";
import { ReactionEmojiSchema, toReactionsView } from "./chat-reactions";
import type { MessageReactions } from "./chat-reactions";
import type { DealEvent } from "./deal-events";
import { DEAL_HISTORY_LIMIT, PHASES } from "./engine";
import type { GameState } from "./engine";
import {
  HeldActionKindSchema,
  logPlayerFields,
  NumberCardValueSchema,
  WinnerSchema,
} from "./game-events";
import { LOG_LIMIT, LogEntrySchema } from "./game-log";
import type { LogEntry } from "./game-log";
import { MAX_SPECTATORS } from "./moves";
import { ROUND_STATUSES } from "./player";
import type { Player } from "./player";
import {
  AvatarSchema,
  IdListSchema,
  IdSchema,
  nonNegativeInteger,
  NullableIdSchema,
  ofType,
  UuidSchema,
} from "./schema";
import { applyListUpdate, listUpdateSince } from "./sequenced-list";
import type { ListSpec, ListUpdate, ReceivedList } from "./sequenced-list";
import { RoomSettingsSchema } from "./settings";
import type { RoomSettings } from "./settings";
import { clipText, NAME_TEXT_LIMIT } from "./text";

export const HEARTBEAT_PING = "ping";
export const HEARTBEAT_PONG = "pong";

/** How often a client pings the room to show it's still there. */
export const HEARTBEAT_INTERVAL_MS = 10_000;

/** A socket that hasn't pinged for this long is treated as gone. */
export const HEARTBEAT_STALE_MS = 25_000;

/** The least time between typing starts sent by one browser. */
export const TYPING_SEND_MS = 3000;

/**
 * The least time between typing starts the room relays for one seat.
 * Shorter than `TYPING_SEND_MS`, so network jitter doesn't drop honest pings.
 */
export const TYPING_RELAY_MS = 2000;

/** How long a typing start remains active without another one. */
export const TYPING_SHOWN_MS = 5000;
export const PROTOCOL_VERSION = 4;
export const ROOM_SUBPROTOCOL = "flip7-room";
export const REJOIN_SUBPROTOCOL_PREFIX = "flip7-rejoin.";

export { REJOIN_TOKEN_PATTERN } from "./schema";

/** How many of a player's accepted moves the room remembers, so a reconnecting Seat can confirm its own. */
export const RECEIPT_LIMIT = 8;

export const PROTOCOL_QUERY_PARAM = "protocol";

export const ROOM_REMOVED_CLOSE_CODE = 4001;
export const ROOM_MISSING_CLOSE_CODE = 4002;
export const ROOM_UPDATING_CLOSE_CODE = 4003;
export const RELOAD_REQUIRED_CLOSE_CODE = 4004;

/** The Room has no space for another connection right now. The browser stops and offers to try again. */
export const ROOM_BUSY_CLOSE_CODE = 4005;

/** A Visitor didn't join or start watching in time. The browser reconnects. */
export const VISITOR_EXPIRED_CLOSE_CODE = 4006;
export const ROOM_PARTY = "game-room";

export const CODE_LENGTH = 5;
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`, "u");

export const normalizeCode = (raw: string) => {
  const code = raw.trim().toUpperCase();

  return CODE_PATTERN.test(code) ? code : null;
};

const INVISIBLE_CHARACTERS = /\p{Cf}|(?!\s)\p{Cc}/u;
const EXTENDED_PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const JOINS_EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]/u;
const NON_LATIN_LETTER = /(?!\p{Script=Latin})[\p{L}\p{M}]/u;

const keepsJoiner = (joiner: string, before: string, after: string) =>
  (NON_LATIN_LETTER.test(before) && NON_LATIN_LETTER.test(after)) ||
  (joiner === "\u200D" &&
    JOINS_EMOJI.test(before) &&
    EXTENDED_PICTOGRAPHIC.test(after));

const visibleCharacters = (raw: string) => {
  const characters = raw.match(/./gsu) ?? [];

  return characters
    .filter((character, index) => {
      if (character !== "\u200C" && character !== "\u200D") {
        return !INVISIBLE_CHARACTERS.test(character);
      }

      return keepsJoiner(
        character,
        characters[index - 1] ?? "",
        characters[index + 1] ?? ""
      );
    })
    .join("");
};

/**
 * Strips characters a name can't show, keeping the joiners that hold an emoji
 * sequence or a non-Latin word together, then cuts it to `NAME_MAX_LENGTH`
 * characters as people see them.
 */
export const cleanName = (raw: string) =>
  clipText(
    visibleCharacters(raw).replaceAll(/\s+/gu, " ").trim(),
    NAME_TEXT_LIMIT
  ).trim();

/** The parts of the room view that are sent as new entries rather than in full. */
export interface RoomLists {
  dealHistory: DealEvent[];
  log: LogEntry[];
}

export type RoomListName = keyof RoomLists;

type ListEntry<K extends RoomListName> = RoomLists[K][number];

const ROOM_LISTS = {
  dealHistory: { limit: DEAL_HISTORY_LIMIT, seqOf: (event) => event.seq },
  log: { limit: LOG_LIMIT, seqOf: (entry) => entry.id },
} satisfies { [K in RoomListName]: ListSpec<ListEntry<K>> };

/** Each list's new entries since the previous state message. */
export type RoomListUpdates = { [K in RoomListName]: ListUpdate<ListEntry<K>> };

/** Each list's sequence number, to remember what a broadcast sent. */
export type ListSeqs = Record<RoomListName, number>;

/** A receiver's copy of each list, or null when it has none it can build on. */
export type ReceivedLists = {
  [K in RoomListName]: ReceivedList<ListEntry<K>> | null;
};

export const NO_LISTS: ReceivedLists = { dealHistory: null, log: null };

export const RoomCodeSchema = v.pipe(v.string(), v.regex(CODE_PATTERN));

const SpectatorCountSchema = v.pipe(
  nonNegativeInteger,
  v.maxValue(MAX_SPECTATORS)
);

const RoomPreviewSchema = v.object({
  code: RoomCodeSchema,
  locked: v.boolean(),
  phase: v.picklist(PHASES),
  players: v.array(
    v.object({
      avatar: AvatarSchema,
      id: IdSchema,
      name: v.string(),
    })
  ),
  spectatorCount: SpectatorCountSchema,
});

export type RoomPreview = v.InferOutput<typeof RoomPreviewSchema>;

const listUpdateSchema = <EntrySchema extends v.GenericSchema>(
  entry: EntrySchema
) =>
  v.object({
    after: v.nullable(nonNegativeInteger),
    entries: v.array(entry),
    first: v.pipe(nonNegativeInteger, v.minValue(1)),
    seq: nonNegativeInteger,
  });

const cardFields = { id: nonNegativeInteger };

export const HeldActionCardSchema = v.object({
  ...cardFields,
  kind: HeldActionKindSchema,
}) satisfies v.GenericSchema<unknown, HeldActionCard>;

const SecondChanceCardSchema = v.object({
  ...cardFields,
  kind: v.literal("secondChance"),
});

export const ActionCardSchema = v.union([
  HeldActionCardSchema,
  SecondChanceCardSchema,
]);

export const CardSchema: v.GenericSchema<unknown, Card> = v.union([
  ActionCardSchema,
  v.object({ ...cardFields, kind: v.literal("double") }),
  v.object({
    ...cardFields,
    kind: v.literal("number"),
    value: NumberCardValueSchema,
  }),
  v.object({
    ...cardFields,
    kind: v.literal("modifier"),
    value: v.picklist(ADDITIVE_MODIFIER_VALUES),
  }),
]);

const actionResults = [
  v.object({
    byId: NullableIdSchema,
    kind: v.picklist(["freeze", "flipThree", "gift"]),
    playerId: IdSchema,
  }),
  v.object({ kind: v.literal("discard"), playerId: IdSchema }),
] as const;

const dealSequence = { seq: nonNegativeInteger };

export const DealEventSchema: v.GenericSchema<unknown, DealEvent> = v.variant(
  "type",
  [
    v.object({
      ...dealSequence,
      card: CardSchema,
      flip: v.nullable(
        v.object({ index: nonNegativeInteger, total: nonNegativeInteger })
      ),
      hit: v.optional(v.literal(true)),
      playerId: IdSchema,
      result: v.variant("kind", [
        ...actionResults,
        v.object({
          kind: v.picklist(["kept", "bust", "held", "choice", "flipSeven"]),
        }),
        v.object({
          kind: v.literal("saved"),
          secondChanceId: nonNegativeInteger,
        }),
      ]),
      type: v.literal("draw"),
    }),
    v.object({
      ...dealSequence,
      card: ActionCardSchema,
      result: v.variant("kind", actionResults),
      source: v.picklist(["held", "choice"]),
      type: v.literal("action"),
    }),
    v.object({
      ...dealSequence,
      card: HeldActionCardSchema,
      result: v.object({ kind: v.literal("assigned"), playerId: IdSchema }),
      source: v.literal("held"),
      type: v.literal("action"),
    }),
    v.object({
      ...dealSequence,
      deckCount: nonNegativeInteger,
      type: v.literal("reshuffle"),
    }),
    v.object({ ...dealSequence, type: v.literal("outOfCards") }),
  ]
);

const MessageKeySchema = v.pipe(v.string(), v.regex(/^[1-9]\d*$/u));

const ReactionsSchema: v.GenericSchema<
  unknown,
  Partial<Record<number, MessageReactions>>
> = v.record(MessageKeySchema, v.record(IdSchema, ReactionEmojiSchema));

export const PlayerSchema = v.object({
  avatar: AvatarSchema,
  bot: v.boolean(),
  bustCard: v.nullable(CardSchema),
  connected: v.boolean(),
  hand: v.array(CardSchema),
  id: IdSchema,
  lastRound: v.nullable(
    v.object({
      doubled: v.boolean(),
      flipSeven: v.boolean(),
      modifiers: nonNegativeInteger,
      numbers: nonNegativeInteger,
      total: nonNegativeInteger,
    })
  ),
  name: logPlayerFields.name,
  score: nonNegativeInteger,
  status: v.picklist(ROUND_STATUSES),
}) satisfies v.GenericSchema<unknown, Player>;

export const ChoiceSchema = v.nullable(
  v.object({
    card: ActionCardSchema,
    chooserId: IdSchema,
    options: IdListSchema,
  })
);

const SentRoomViewSchema = v.object({
  choice: ChoiceSchema,
  code: RoomCodeSchema,
  dealerId: NullableIdSchema,
  dealSeq: nonNegativeInteger,
  deckCount: nonNegativeInteger,
  discardCount: nonNegativeInteger,
  drawSeq: nonNegativeInteger,
  flips: v.array(
    v.object({
      remaining: v.pipe(nonNegativeInteger, v.maxValue(FLIP_THREE_COUNT)),
      targetId: IdSchema,
    })
  ),
  games: nonNegativeInteger,
  held: v.array(v.object({ card: ActionCardSchema, ownerId: IdSchema })),
  hostId: NullableIdSchema,
  moveSeq: nonNegativeInteger,
  phase: v.picklist(PHASES),
  players: v.array(PlayerSchema),
  reactions: ReactionsSchema,
  round: nonNegativeInteger,
  settings: v.looseObject(RoomSettingsSchema.entries),
  spectatorCount: SpectatorCountSchema,
  turnId: NullableIdSchema,
  winner: WinnerSchema,
  winnerIds: IdListSchema,
});

/** The room view as sent: everything but the lists, which come as updates. */
export type SentRoomView = Omit<
  v.InferOutput<typeof SentRoomViewSchema>,
  "settings"
> & {
  settings: RoomSettings;
};

export type RoomView = SentRoomView & RoomLists;

/** Both views of the room belong to the same game. */
export const sameGame = (previous: RoomView, current: RoomView) =>
  current.games === previous.games;

/** Both views of the room show the same round of the same game. */
export const sameRound = (previous: RoomView, current: RoomView) =>
  sameGame(previous, current) && current.round === previous.round;

/** A round was dealt between two views of the room: a game started, or the next round began. */
export const roundStarted = (previous: RoomView, current: RoomView) =>
  current.phase !== "lobby" &&
  (previous.phase === "lobby" || !sameRound(previous, current));

const MessageSchema = v.variant("type", [
  ofType("preview", { room: RoomPreviewSchema }),
  ofType("welcome", {
    playerId: IdSchema,
    receipts: v.pipe(v.array(UuidSchema), v.maxLength(RECEIPT_LIMIT)),
  }),
  ofType("watching", {}),
  ofType("watchError", { message: v.string() }),
  ofType("accepted", { requestId: UuidSchema }),
  ofType("rejected", {
    message: v.string(),
    requestId: UuidSchema,
    stale: v.boolean(),
  }),
  ofType("typing", { active: v.boolean(), playerId: IdSchema }),
  ofType("error", { message: v.string() }),
  ofType("state", {
    lists: v.object({
      dealHistory: listUpdateSchema(DealEventSchema),
      log: listUpdateSchema(LogEntrySchema),
    } satisfies {
      [Name in RoomListName]: v.GenericSchema<unknown, RoomListUpdates[Name]>;
    }),
    room: SentRoomViewSchema,
  }),
]);

export type ServerMessage = v.InferOutput<typeof MessageSchema>;

export type PreviewMessage = Extract<ServerMessage, { type: "preview" }>;

export const toRoomPreview = (
  code: string,
  state: GameState,
  spectatorCount: number
) =>
  ({
    room: {
      code,
      locked: state.settings.locked,
      phase: state.phase,
      players: state.players.map(({ avatar, id, name }) => ({
        avatar,
        id,
        name,
      })),
      spectatorCount,
    },
    type: "preview",
  }) satisfies PreviewMessage;

export type StateMessage = Extract<ServerMessage, { type: "state" }>;

export const toRoomView = (
  code: string,
  state: GameState,
  spectatorCount = 0
) => {
  const { choice, flips, held } = projectActionCards(state);

  const view: RoomView = {
    choice,
    code,
    dealerId:
      state.phase === "lobby"
        ? null
        : (state.players[state.dealerIndex]?.id ?? null),
    deckCount: state.deck.length,
    discardCount: state.discard.length,
    dealHistory: state.dealHistory,
    dealSeq: state.dealSeq,
    drawSeq: state.drawSeq,
    games: state.games,
    flips,
    held,
    hostId: state.hostId,
    log: state.log,
    moveSeq: state.moveSeq,
    phase: state.phase,
    players: state.players.map((player) => ({ ...player })),
    reactions: toReactionsView(state.chatReactions),
    round: state.round,
    settings: state.settings,
    spectatorCount,
    turnId: state.turnId,
    winner: state.winner,
    winnerIds: state.winnerIds,
  };

  return view;
};

/** The lists' sequence numbers now, to remember what a broadcast sent. */
export const listSeqsOf = (state: GameState) => {
  const seqs: ListSeqs = {
    dealHistory: state.dealSeq,
    log: state.logSeq,
  };

  return seqs;
};

/** A state message with each list sent since `since`, or in full where `since` doesn't say. */
export const toStateMessage = (
  code: string,
  state: GameState,
  since: Partial<ListSeqs> = {},
  spectatorCount = 0
) => {
  const { dealHistory, log, ...room } = toRoomView(code, state, spectatorCount);

  const message: StateMessage = {
    lists: {
      dealHistory: listUpdateSince(
        { clearedAt: 0, entries: dealHistory, seq: state.dealSeq },
        since.dealHistory,
        ROOM_LISTS.dealHistory
      ),
      log: listUpdateSince(
        { clearedAt: state.logClearedAt, entries: log, seq: state.logSeq },
        since.log,
        ROOM_LISTS.log
      ),
    },
    room,
    type: "state",
  };

  return message;
};

/**
 * Rebuilds the full room view from a state message and the lists received so
 * far. A list whose update doesn't follow on from what was received keeps its
 * old entries and is named in `gaps`; ask the room for the full lists.
 */
export const receiveState = (
  received: ReceivedLists,
  message: StateMessage
) => {
  const gaps: RoomListName[] = [];

  const history = applyListUpdate(
    received.dealHistory,
    message.lists.dealHistory,
    ROOM_LISTS.dealHistory
  );

  const log = applyListUpdate(received.log, message.lists.log, ROOM_LISTS.log);

  if (!history) {
    gaps.push("dealHistory");
  }

  if (!log) {
    gaps.push("log");
  }

  const lists: ReceivedLists = {
    dealHistory: history ?? received.dealHistory,
    log: log ?? received.log,
  };

  const room: RoomView = {
    ...message.room,
    dealHistory: lists.dealHistory?.entries ?? [],
    log: lists.log?.entries ?? [],
  };

  return { gaps, lists, room };
};

const ServerMessageJsonSchema = v.pipe(
  v.string(),
  v.parseJson(),
  MessageSchema
);

export const parseServerMessage = (raw: string) => {
  const result = v.safeParse(ServerMessageJsonSchema, raw, {
    abortEarly: true,
  });

  return result.success ? result.output : null;
};
