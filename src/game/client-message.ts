import * as v from "valibot";

import { ReactionEmojiSchema } from "./chat-reactions";
import { CHAT_TEXT_LIMIT } from "./game-log";
import {
  integer,
  nonNegativeInteger,
  RejoinTokenSchema,
  UuidSchema,
} from "./schema";
import { RoomSettingsSchema } from "./settings";
import { NAME_TEXT_LIMIT } from "./text";

/** Leaves room for a maximum-length chat escaped as JSON and its envelope. */
export const CLIENT_MESSAGE_BYTE_LIMIT = 48 * 1024;
const encoder = new TextEncoder();

const IdSchema = v.pipe(v.string(), v.maxLength(64));

const RequestIdSchema = v.optional(UuidSchema);

const ForIdSchema = v.optional(IdSchema);

const MoveSeqSchema = nonNegativeInteger;

const SequencedCommandSchemas = [
  v.object({
    moveSeq: MoveSeqSchema,
    requestId: RequestIdSchema,
    type: v.literal("start"),
  }),
  v.object({
    forId: ForIdSchema,
    moveSeq: MoveSeqSchema,
    requestId: RequestIdSchema,
    type: v.literal("hit"),
  }),
  v.object({
    forId: ForIdSchema,
    moveSeq: MoveSeqSchema,
    requestId: RequestIdSchema,
    type: v.literal("stay"),
  }),
  v.object({
    forId: ForIdSchema,
    moveSeq: MoveSeqSchema,
    requestId: RequestIdSchema,
    targetId: IdSchema,
    type: v.literal("choose"),
  }),
  v.object({
    moveSeq: MoveSeqSchema,
    requestId: RequestIdSchema,
    type: v.literal("nextRound"),
  }),
  v.object({
    moveSeq: MoveSeqSchema,
    requestId: RequestIdSchema,
    type: v.literal("lobby"),
  }),
] as const;

const SEQUENCED_COMMAND_TYPES = new Set<string>(
  SequencedCommandSchemas.map((schema) => schema.entries.type.literal)
);

export const isSequencedCommandType = (type: string) =>
  SEQUENCED_COMMAND_TYPES.has(type);

const GameCommandSchema = v.variant("type", [
  ...SequencedCommandSchemas,
  v.object({ requestId: RequestIdSchema, type: v.literal("addBot") }),
  v.object({
    ...v.partial(RoomSettingsSchema).entries,
    requestId: RequestIdSchema,
    type: v.literal("configure"),
  }),
  v.object({
    playerId: IdSchema,
    requestId: RequestIdSchema,
    type: v.literal("kick"),
  }),
  v.object({
    playerId: IdSchema,
    requestId: RequestIdSchema,
    type: v.literal("makeHost"),
  }),
  v.object({ requestId: RequestIdSchema, type: v.literal("leave") }),
  v.object({
    emoji: v.nullable(ReactionEmojiSchema),
    messageId: v.pipe(integer, v.minValue(1)),
    requestId: RequestIdSchema,
    type: v.literal("react"),
  }),
]);

const ClientMessageSchema = v.variant("type", [
  ...GameCommandSchema.options,
  v.object({
    avatar: v.optional(v.number()),
    name: v.pipe(v.string(), v.maxLength(NAME_TEXT_LIMIT.units)),
    token: RejoinTokenSchema,
    type: v.literal("join"),
  }),
  v.object({
    text: v.pipe(v.string(), v.maxLength(CHAT_TEXT_LIMIT.units)),
    type: v.literal("chat"),
  }),
  v.object({ active: v.boolean(), type: v.literal("typing") }),
  v.object({ type: v.literal("sync") }),
  v.object({ type: v.literal("watch") }),
  v.object({ type: v.literal("watchInstead") }),
  v.object({ type: v.literal("stopWatching") }),
]);

export type ClientMessage = v.InferOutput<typeof ClientMessageSchema>;

export type GameCommand = v.InferOutput<typeof GameCommandSchema>;

/** Commands that can run alongside a pending move and need no reconnect confirmation. */
export const isRoomCommand = (command: GameCommand) =>
  command.type === "configure" ||
  command.type === "kick" ||
  command.type === "makeHost" ||
  command.type === "react" ||
  command.type === "leave";

const ClientMessageJsonSchema = v.pipe(
  v.string(),
  v.parseJson(),
  ClientMessageSchema
);

export const parseClientMessage = (raw: string) => {
  const maxUtf8Bytes = raw.length * 3;

  if (
    raw.length > CLIENT_MESSAGE_BYTE_LIMIT ||
    (maxUtf8Bytes > CLIENT_MESSAGE_BYTE_LIMIT &&
      encoder.encode(raw).byteLength > CLIENT_MESSAGE_BYTE_LIMIT)
  ) {
    return null;
  }

  const result = v.safeParse(ClientMessageJsonSchema, raw);

  return result.success ? result.output : null;
};
